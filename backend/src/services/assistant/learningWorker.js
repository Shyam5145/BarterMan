import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { Conversation } from '../../models/Conversation.js';
import { Listing } from '../../models/Listing.js';
import { Message } from '../../models/Message.js';
import { ListingAssistant, SellerAssistant } from '../../models/SellerAssistant.js';
import { emitToUser } from '../../realtime/socket.js';
import { geminiConfigured, generateStructured } from './gemini.js';
import { lockSellerMemory, storeFinding } from './learnedMemory.js';
import { duplicatesListing, eligibleExchangeText, eligibleLearningText, extractionInstructions, extractionOutput, extractionSchema, validateFinding } from './memoryFacts.js';
import { contextualFindings } from './contextualMemory.js';

const maxQueueAge = 7 * 86400000;

function cutoff(conversation, settings, configuration) {
  if (!conversation?.assistantConsentAt || !settings?.learningSince ||
      !settings.preferences.autoLearn || !settings.preferences.consent || configuration?.preferences.learnFromChats === false) return null;
  return new Date(Math.max(conversation.assistantConsentAt, settings.learningSince, settings.memoryResetAt ?? 0,
    configuration?.preferences.learnFromChatsSince ?? 0));
}

const learningSettings = (conversation) => ListingAssistant.findOne({ _id: conversation.listing, seller: conversation.seller });

function pendingMessages(conversation) {
  return {
    conversation: conversation._id, sender: conversation.seller, learningCandidate: true,
    learningProcessedAt: null, offer: { $exists: false },
    $and: [{ $or: [{ assistant: { $ne: true } }, { assistantEdited: true }] }],
  };
}

async function sourceContext(conversation, messages, since) {
  const earliest = messages[0].createdAt;
  const latest = messages.at(-1).createdAt;
  const buyerMessages = await Message.find({
    conversation: conversation._id, sender: conversation.buyer, assistant: { $ne: true }, offer: { $exists: false },
    createdAt: { $gte: new Date(Math.max(since, earliest.getTime() - 20 * 60000)), $lte: latest },
  }).select('text createdAt').sort({ createdAt: -1, _id: -1 }).limit(12).lean();
  return messages.map((message) => {
    const question = buyerMessages.find((item) => item.createdAt < message.createdAt && item.text.includes('?') && eligibleLearningText(item.text));
    return { messageId: String(message._id), sellerText: message.text, ...(question ? { buyerQuestion: question.text.slice(0, 160) } : {}) };
  });
}

async function finishBatch(job, messages, findings, expectedCutoff, claimTime) {
  const changed = await mongoose.connection.transaction(async (session) => {
    const current = await Conversation.findOne({ _id: job._id, learningLease: job.learningLease }).session(session);
    if (!current) return false;
    const settings = await SellerAssistant.findById(job.seller).session(session);
    const listing = await Listing.exists({ _id: current.listing, seller: current.seller }).session(session);
    const configuration = await learningSettings(current).session(session);
    const since = cutoff(current, settings, configuration);
    const filter = pendingMessages(current);
    let stored = false;
    // Opt-outs and resets invalidate an in-flight extraction without replaying its sources.
    if (since && listing && configuration?.preferences.learnFromChats !== false && since.getTime() === expectedCutoff?.getTime()) {
      await lockSellerMemory(current.seller, session);
      if (configuration) await ListingAssistant.updateOne({ _id: configuration._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
      for (const { finding, message } of findings) {
        await storeFinding({ seller: current.seller, listing: current.listing, conversation: current._id, message }, finding, session);
        stored = true;
      }
    }

    const staleBefore = new Date(Math.max(since ?? claimTime, claimTime - maxQueueAge));
    await Message.updateMany({
      ...filter, $or: [{ _id: { $in: messages.map((message) => message._id) } },
        configuration?.preferences.learnFromChats === false ? { createdAt: { $lte: claimTime } } : { createdAt: { $lt: staleBefore } }],
    }, { $set: { learningProcessedAt: new Date() } }, { session });
    const remaining = await Message.countDocuments(filter).session(session);
    const update = {
      $set: { learningPending: remaining, learningFailures: 0, ...(messages.length && { learningAnalysedAt: new Date() }) },
      $unset: { learningLease: '', learningLeaseUntil: '', learningRetryAt: '' },
    };
    if (!remaining) {
      delete update.$set.learningPending;
      update.$unset.learningPending = '';
      update.$unset.learningDueAt = '';
    }
    else if (!current.learningDueAt || current.learningDueAt <= claimTime) update.$set.learningDueAt = new Date();
    await Conversation.updateOne({ _id: current._id, learningLease: job.learningLease }, update, { session });
    return stored;
  });
  if (changed || messages.length) emitToUser(job.seller, 'assistant:changed', { conversationId: String(job._id) });
}

export async function processNextLearningBatch() {
  if (!geminiConfigured) return false;
  const now = new Date();
  const { batchSize } = env.assistantLearning;
  const job = await Conversation.findOneAndUpdate({
    $and: [
      { $or: [{ learningDueAt: { $lte: now } }, { learningPending: { $gte: batchSize } }] },
      { $or: [{ learningLeaseUntil: null }, { learningLeaseUntil: { $lte: now } }] },
      { $or: [{ learningRetryAt: null }, { learningRetryAt: { $lte: now } }] },
    ],
  }, { $set: {
    learningLease: new mongoose.Types.ObjectId(),
    learningLeaseUntil: new Date(now.getTime() + env.gemini.timeoutMs + 60000),
  } }, { new: true, sort: { learningDueAt: 1 } });
  if (!job) return false;

  try {
    const [settings, listing, configuration] = await Promise.all([
      SellerAssistant.findById(job.seller).lean(),
      Listing.findOne({ _id: job.listing, seller: job.seller })
        .select('description condition availability pickupLocation pickupInstructions').lean(),
      learningSettings(job).lean(),
    ]);
    const since = cutoff(job, settings, configuration);
    const batch = since && listing && configuration?.preferences.learnFromChats !== false ? await Message.find({
      ...pendingMessages(job), createdAt: { $gte: new Date(Math.max(since, now - maxQueueAge)) },
    }).select('text createdAt assistantEdited').sort({ createdAt: 1, _id: 1 }).limit(batchSize).lean() : [];
    const findings = batch.flatMap((message) => {
      if (!eligibleExchangeText(message.text)) return [];
      const text = message.text.trim();
      const words = text.match(/\p{L}+/gu) ?? [];
      if (!words.length) return [];
      const casual = /\b(?:bro|nah|yep|hey|yo|no worries|gonna|wanna)\b/i.test(text);
      const formal = /\b(?:kindly|certainly|thank you for)\b/i.test(text);
      const value = casual ? 'casual' : formal ? 'professional' : words.length <= 8 ? 'concise' : 'friendly';
      return [{ message, finding: { kind: 'tone', slot: 'tone', value, listingScoped: false } }];
    });
    for (const message of batch) {
      if (!eligibleExchangeText(message.text)) continue;
      const preceding = await Message.find({
        conversation: job._id, sender: job.buyer, offer: { $exists: false },
        createdAt: { $gte: since, $lte: message.createdAt },
        $or: [{ createdAt: { $lt: message.createdAt } }, { _id: { $lt: message._id } }],
      }).select('text').sort({ createdAt: -1, _id: -1 }).limit(3).lean();
      const exchange = preceding.reverse().map((item) => ({ ...item, role: 'buyer',
        text: eligibleExchangeText(item.text) ? item.text : '' }));
      for (const finding of contextualFindings(message, exchange)) {
        if (!duplicatesListing(finding, listing)) findings.push({ finding, message });
        if (['pickupLocation', 'pickupTiming'].includes(finding.kind)) {
          findings.push({ finding: { ...finding, listingScoped: false }, message });
        }
      }
    }
    const sources = batch.filter(({ text, assistantEdited }) => !assistantEdited && eligibleLearningText(text))
      .filter((message) => !findings.some((entry) => entry.message === message && entry.finding.listingScoped));
    if (sources.length) {
      const context = await sourceContext(job, sources, since);
      // Recheck consent just before sharing context. Finish also rechecks under transaction.
      const current = await Conversation.findOne({ _id: job._id, learningLease: job.learningLease });
      const currentSettings = await SellerAssistant.findById(job.seller).lean();
      const currentConfiguration = await learningSettings(job).lean();
      if (cutoff(current, currentSettings, currentConfiguration)?.getTime() === since.getTime()) {
        const result = await generateStructured({
          seller: job.seller, actor: job.seller, context: { sellerMessages: context },
          schema: extractionSchema, validator: extractionOutput, instructions: extractionInstructions,
          maxOutputTokens: 1600, cacheable: false,
        });
        const byId = new Map(sources.map((message) => [String(message._id), message]));
        const seen = new Set();
        for (const item of result.findings) {
          const message = byId.get(item.messageId);
          const question = context.find(({ messageId }) => messageId === item.messageId)?.buyerQuestion;
          const finding = validateFinding(item, message, question ? [{ text: question }] : []);
          if (!finding || duplicatesListing(finding, listing)) continue;
          if (finding.kind === 'tone') continue;
          const key = `${item.messageId}:${finding.listingScoped}:${finding.slot}`;
          if (seen.has(key)) continue;
          seen.add(key);
          findings.push({ finding, message });
        }
      }
    }
    await finishBatch(job, batch, findings, since, now);
  } catch (error) {
    // Keep unprocessed messages available after a temporary provider or quota failure.
    const failures = (job.learningFailures ?? 0) + 1;
    const minutes = Math.min(60, (error.status === 429 ? 5 : 1) * 2 ** Math.min(failures - 1, 6));
    await Conversation.updateOne({ _id: job._id, learningLease: job.learningLease }, {
      $set: { learningRetryAt: new Date(Date.now() + minutes * 60000), learningFailures: failures },
      $unset: { learningLease: '', learningLeaseUntil: '' },
    });
    emitToUser(job.seller, 'assistant:changed', { conversationId: String(job._id) });
    if (error.status !== 429) console.error('Assistant learning batch deferred.');
  }
  return true;
}

export function startAssistantLearning() {
  if (!geminiConfigured) return;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await processNextLearningBatch();
    } catch {
      console.error('Assistant learning queue unavailable.');
    } finally {
      running = false;
    }
  }, 4000);
  timer.unref();
}
