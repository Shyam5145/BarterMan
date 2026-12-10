import { createHash } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { env } from '../../config/env.js';
import { AssistantQuota } from '../../models/SellerAssistant.js';
import { ApiError } from '../../utils/http.js';
import { assistantDebug } from './diagnostics.js';

const client = env.gemini.apiKey ? new GoogleGenAI({ apiKey: env.gemini.apiKey, vertexai: false }) : null;
export const geminiConfigured = Boolean(client);
const cache = new Map();
let quotaCooldown = 0;

async function reserveBucket(id, limit, expiresAt) {
  // The query predicate and increment are atomic. Upsert can hit the same ID when full.
  try {
    await AssistantQuota.findOneAndUpdate(
      { _id: id, count: { $lt: limit } },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
      { upsert: true, setDefaultsOnInsert: false },
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    // A concurrent first request may have inserted a bucket with capacity remaining.
    const result = await AssistantQuota.updateOne({ _id: id, count: { $lt: limit } }, { $inc: { count: 1 } });
    if (!result.modifiedCount) throw new ApiError(429, 'ASSISTANT_LIMIT', 'The assistant request limit has been reached. Try again later.');
  }
}

export function reserveMinute(userId) {
  const minute = Math.floor(Date.now() / 60000);
  return reserveBucket(`minute:${minute}:${userId}`, env.gemini.perMinute, new Date((minute + 2) * 60000));
}

async function reserveDaily(seller, actor) {
  const day = Math.floor(Date.now() / 86400000);
  const expiresAt = new Date((day + 2) * 86400000);
  if (actor !== seller) await reserveBucket(`actor:${day}:${actor}`, env.gemini.perUser, expiresAt);
  await reserveBucket(`seller:${day}:${seller}`, env.gemini.perUser, expiresAt);
  await reserveBucket(`global:${day}`, env.gemini.daily, expiresAt);
}

export async function generateStructured({ seller, actor, context, schema, validator, instructions, maxOutputTokens = 160, cacheable = true }) {
  if (!client) throw new ApiError(503, 'ASSISTANT_UNCONFIGURED', 'Gemini is not configured on the BarterMan server.');
  const contents = JSON.stringify(context);
  const key = createHash('sha256').update(`${seller}:${env.gemini.model}:${instructions}:${JSON.stringify(schema)}:${contents}`).digest('hex');
  const now = Date.now();
  const entry = cacheable ? cache.get(key) : undefined;
  if (entry?.expires > now) {
    assistantDebug('gemini.cache_hit', { geminiCalled: false });
    return entry.value;
  }
  if (quotaCooldown > now) {
    assistantDebug('gemini.skipped', { geminiCalled: false, status: 429, reason: 'provider_cooldown' });
    throw new ApiError(429, 'GEMINI_QUOTA', 'Gemini is temporarily out of quota. Try again later.');
  }

  await reserveDaily(String(seller), String(actor));

  assistantDebug('gemini.request', { model: env.gemini.model, geminiCalled: true });
  let response;
  try {
    response = await client.models.generateContent({
      model: env.gemini.model,
      contents,
      config: {
        systemInstruction: instructions,
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
        maxOutputTokens,
        abortSignal: AbortSignal.timeout(env.gemini.timeoutMs),
        httpOptions: { timeout: env.gemini.timeoutMs, retryOptions: { attempts: 1 } },
        ...(env.gemini.model.startsWith('gemini-3')
          ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
          : { thinkingConfig: { thinkingBudget: 0 } }),
      },
    });
  } catch (error) {
    const status = Number(error.status) || null;
    assistantDebug('gemini.request_failed', { status, model: env.gemini.model, timeout: ['AbortError', 'TimeoutError'].includes(error.name) });
    if (status === 429) {
      quotaCooldown = Date.now() + 60000;
      throw new ApiError(429, 'GEMINI_QUOTA', 'Gemini is temporarily out of quota. Try again later.');
    }
    if (['AbortError', 'TimeoutError'].includes(error.name)) {
      throw new ApiError(504, 'GEMINI_TIMEOUT', 'Gemini took too long to respond. Try again.');
    }
    // Provider errors can contain request data. Keep them out of logs and responses.
    const failure = new ApiError(503, 'GEMINI_UNAVAILABLE', 'Gemini could not generate a reply. Try again later.');
    failure.providerStatus = status;
    throw failure;
  }

  const finish = response.candidates?.[0]?.finishReason;
  let parsed;
  try {
    parsed = JSON.parse(response.text ?? '');
  } catch {
    assistantDebug('gemini.invalid_response', { stage: 'json', finish });
    throw new ApiError(503, 'GEMINI_RESPONSE_INVALID', 'Gemini returned an unreadable response.');
  }
  const result = validator.safeParse(parsed);
  if (!result.success) {
    assistantDebug('gemini.invalid_response', { stage: 'schema', finish, issueCount: result.error.issues.length });
    throw new ApiError(503, 'GEMINI_RESPONSE_INVALID', 'Gemini returned a response in an unexpected format.');
  }
  assistantDebug('gemini.response_parsed', { finish });
  if (cacheable) {
    if (cache.size >= 256) cache.delete(cache.keys().next().value);
    cache.set(key, { value: result.data, expires: now + 120000 });
  }
  return result.data;
}
