import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { Conversation } from '../../models/Conversation.js';
import { Listing } from '../../models/Listing.js';
import { Message } from '../../models/Message.js';
import { Offer } from '../../models/Offer.js';
import { AssistantReply, ListingAssistant, SellerAssistant, SellerMemory } from '../../models/SellerAssistant.js';
import { emitToUser, isUserOnline } from '../../realtime/socket.js';
import { ApiError } from '../../utils/http.js';
import { publishMessage, saveMessage } from '../chat.js';
import { reserveMinute } from './gemini.js';
import { assistantDebug } from './diagnostics.js';
import { lockSellerMemory, relevantLearnedMemory, storeFinding } from './learnedMemory.js';
import { approvedFaq, recordMemory, replySignals } from './memory.js';
import { listingDefaults, sellerDefaults } from './preferences.js';
import { makeReply } from './response.js';

const listingFields = 'seller title description category condition listingType price rentalPrice rentalDuration status availability exchangeFor pickupLocation pickupInstructions';
const eligibleStatuses = ['active', 'pending'];
const staleReply = () => new ApiError(409, 'ASSISTANT_STALE', 'This suggestion is out of date. You can reply directly in the chat.');

export function announceAssistant(conversation, { both = false } = {}) {
  const event = { conversationId: String(conversation._id) };
  emitToUser(conversation.seller, 'assistant:changed', event);
  if (both) emitToUser(conversation.buyer, 'assistant:changed', event);
}

function emitTyping(conversation, trigger, isTyping) {
  const event = { conversationId: String(conversation._id), jobId: String(trigger), isTyping };
  emitToUser(conversation.buyer, 'assistant:typing', event);
  emitToUser(conversation.seller, 'assistant:typing', event);
}

export async function loadAssistantContext(seller, listingId, session = null) {
  // The driver does not support concurrent operations inside a single transaction.
  const queries = [
    Listing.findOne({ _id: listingId, seller }).select(`${listingFields} +assistantAcceptedOffer`).lean(),
    SellerAssistant.findById(seller).lean(),
    ListingAssistant.findOne({ _id: listingId, seller }).lean(),
    SellerMemory.findById(seller).select('items').lean(),
    relevantLearnedMemory(seller, listingId),
  ];
  const results = [];
  if (session) {
    for (const query of queries) results.push(await query.session(session));
  } else {
    results.push(...await Promise.all(queries));
  }
  const [listing, settings, listingSettings, storedMemory, learned] = results;
  const preferences = { ...sellerDefaults, ...settings?.preferences };
  const policy = { ...listingDefaults, ...listingSettings?.preferences };
  const sellerMemory = (storedMemory?.items ?? []).filter((item) => item.approved && item.kind !== 'faq');
  const scoped = (item) => ({ kind: item.kind, slot: item.slot, value: item.value, referenceAt: item.referenceAt,
    ...(item.slot === 'detail:warranty' && { learnedAt: item.sources?.[0]?.at ?? item.createdAt }) });
  const memory = [
    ...sellerMemory.map(scoped),
    ...learned.filter((item) => !item.listing).map(scoped),
  ];
  const listingMemory = learned.filter((item) => item.listing).map(scoped);
  const fingerprint = createHash('sha256').update(JSON.stringify({
    listing, settingsRevision: settings?.revision, listingRevision: listingSettings?.revision, memory, listingMemory,
  })).digest('hex');
  return { listing, preferences, policy, memory, listingMemory, fingerprint };
}

function consentApplies(conversation, trigger) {
  return Boolean(conversation.assistantConsentAt && trigger.createdAt >= conversation.assistantConsentAt);
}

async function permissions(conversation, trigger, session) {
  if (!conversation || conversation.assistantPaused || !consentApplies(conversation, trigger) ||
      String(conversation.lastMessageId) !== String(trigger._id) || String(conversation.buyer) !== String(trigger.sender)) return null;
  const context = await loadAssistantContext(conversation.seller, conversation.listing, session);
  if (!context.listing || !eligibleStatuses.includes(context.listing.status) || (trigger.offer && context.listing.assistantAcceptedOffer) ||
      !context.preferences.enabled || !context.preferences.consent || !context.policy.enabled) return null;
  if (context.preferences.mode === 'offline' && await isUserOnline(conversation.seller)) return null;
  return context;
}

export async function assistantThreadState(conversation, role) {
  const state = { consent: Boolean(conversation.assistantConsentAt) };
  if (role === 'buyer') return state;

  const reply = !conversation.assistantPaused && conversation.assistantConsentAt && conversation.lastMessageId
    ? await AssistantReply.findOne({ _id: conversation.lastMessageId, conversation: conversation._id, version: conversation.assistantVersion }).lean()
    : null;
  const context = reply?.status === 'draft' ? await permissions(conversation, {
    _id: reply._id, sender: conversation.buyer, createdAt: reply.createdAt,
  }) : null;
  return {
    ...state,
    paused: Boolean(conversation.assistantPaused),
    generating: reply?.status === 'generating' && Date.now() - reply.createdAt.getTime() < 30000,
    failed: reply?.status === 'failed',
    draft: context?.fingerprint === reply?.fingerprint && reply?.status === 'draft'
      ? { id: String(reply._id), text: reply.text, topic: reply.topic } : null,
  };
}

async function sendReply(replyId, seller, action, editedText, remember, automatic = false) {
  const result = await mongoose.connection.transaction(async (session) => {
    const reply = await AssistantReply.findOne({ _id: replyId, seller, status: automatic ? 'generating' : 'draft' }).session(session);
    if (!reply) throw staleReply();
    const conversation = await Conversation.findById(reply.conversation).session(session);
    if (action === 'reject') {
      reply.status = 'rejected';
      reply.text = undefined;
      reply.expiresAt = undefined;
      await reply.save({ session });
      return { conversation };
    }

    const trigger = await Message.findById(reply._id).select('sender createdAt offer').session(session);
    const context = trigger && await permissions(conversation, trigger, session);
    if (!context || reply.version !== conversation.assistantVersion || reply.fingerprint !== context.fingerprint ||
      (automatic ? context.preferences.mode === 'manual' : context.preferences.mode !== 'manual')) throw staleReply();

    // Take write locks on the records that can invalidate the generated response. A concurrent
    // settings change, listing edit, memory edit, pause or seller message forces a fresh check.
    await lockSellerMemory(seller, session);
    await ListingAssistant.updateOne({ _id: conversation.listing, seller }, { $inc: { __v: 1 } }, { session, timestamps: false });
    await Listing.updateOne({ _id: conversation.listing, seller }, { $inc: { __v: 1 } }, { session, timestamps: false });
    await SellerMemory.updateOne({ _id: seller }, { $inc: { revision: 1 } }, { session, timestamps: false });
    if (trigger.offer?.event === 'offer') {
      const offer = await Offer.updateOne({ _id: trigger.offer.id, status: 'pending' }, { $inc: { __v: 1 } }, { session, timestamps: false });
      if (!offer.matchedCount) throw staleReply();
    }
    if (context.preferences.mode === 'offline' && await isUserOnline(seller)) throw staleReply();
    const text = editedText ?? reply.text;
    const message = await saveMessage(conversation, seller, text, { assistant: true, assistantEdited: text !== reply.text, session });
    if (!automatic) {
      const faq = remember ? approvedFaq(reply.topic, text) : null;
      if (remember && !faq) throw new ApiError(400, 'ASSISTANT_FAQ_INVALID', 'Save only short product details or pickup instructions without private information or price commitments.');
      await recordMemory(seller, replySignals(reply.text, text, context.preferences, context.policy), session);
      if (faq) {
        await storeFinding({
          seller, listing: conversation.listing, conversation: conversation._id, message: message.saved,
        }, { ...faq, slot: `approved:${faq.topic}`, listingScoped: true }, session, true);
      }
    }
    reply.status = 'sent';
    reply.text = undefined;
    reply.expiresAt = undefined;
    await reply.save({ session });
    return { conversation, message };
  });
  if (result.message) await publishMessage(result.message);
  announceAssistant(result.conversation);
}

export async function reviewAssistantReply(conversation, seller, replyId, body) {
  if (!await AssistantReply.exists({ _id: replyId, conversation: conversation._id, seller })) throw staleReply();
  await sendReply(replyId, seller, body.action, body.text, body.remember);
}

async function processBuyerMessage(conversationId, trigger) {
  const conversation = await Conversation.findById(conversationId);
  const before = await permissions(conversation, trigger);
  if (!before) {
    assistantDebug('reply.skipped', { reason: conversation?.assistantPaused ? 'paused' : 'permissions_or_superseded' });
    return;
  }
  const version = conversation.assistantVersion;
  try {
    await AssistantReply.create({
      _id: trigger._id, conversation: conversationId, seller: conversation.seller, version, status: 'generating',
      expiresAt: new Date(Date.now() + 7 * 86400000),
    });
  } catch (error) {
    if (error.code === 11000) return;
    throw error;
  }

  const automatic = before.preferences.mode !== 'manual';
  announceAssistant(conversation);
  if (automatic) emitTyping(conversation, trigger._id, true);
  try {
    const historyFilter = {
      conversation: conversationId, _id: { $lt: trigger._id },
      createdAt: { $gte: conversation.assistantConsentAt, $lte: trigger.createdAt }, offer: { $exists: false },
    };
    const history = await Message.find({ ...historyFilter, assistant: { $ne: true } })
      .sort({ createdAt: -1, _id: -1 }).limit(5).select('sender text createdAt').lean();
    const lastAssistant = await Message.findOne({ ...historyFilter, assistant: true })
      .sort({ createdAt: -1, _id: -1 }).select('text createdAt').lean();
    if (lastAssistant) history.push(lastAssistant);
    const current = await Conversation.findById(conversationId);
    const allowed = await permissions(current, trigger);
    if (!allowed || allowed.fingerprint !== before.fingerprint || current.assistantVersion !== version) throw staleReply();
    const result = await makeReply({
      ...before,
      seller: conversation.seller,
      actor: conversation.buyer,
      history: history.sort((a, b) => +a.createdAt - +b.createdAt || String(a._id).localeCompare(String(b._id))).map((message, index, ordered) => ({
        role: message === lastAssistant ? 'assistant' : conversation.roleOf(message.sender), text: message.text,
        ...(message === lastAssistant && ordered[index - 1] && { trigger: ordered[index - 1].text }),
      })),
      message: trigger.offer ? '' : trigger.text,
      formalOffer: trigger.offer?.event === 'offer' ? trigger.offer.amount : undefined,
      variant: Number.parseInt(String(trigger._id).slice(-4), 16) % 3,
      beforeReply: () => reserveMinute(conversation.buyer),
    });
    const latest = await Conversation.findById(conversationId);
    const after = await permissions(latest, trigger);
    if (!after || before.fingerprint !== after.fingerprint || version !== latest.assistantVersion) throw staleReply();
    if (!result.text) {
      await AssistantReply.updateOne({ _id: trigger._id, status: 'generating' }, { $set: { status: 'superseded' } });
      return;
    }

    await AssistantReply.updateOne({ _id: trigger._id, status: 'generating' }, {
      $set: {
        text: result.text, fingerprint: after.fingerprint, negotiation: result.negotiation, topic: result.topic,
        status: automatic ? 'generating' : 'draft',
      },
    });
    if (automatic) await sendReply(trigger._id, conversation.seller, 'approve', undefined, false, true);
  } catch (error) {
    await AssistantReply.updateOne({ _id: trigger._id, status: 'generating' }, {
      $set: { status: error.code === 'ASSISTANT_STALE' ? 'superseded' : 'failed' },
      $unset: { text: '', fingerprint: '' },
    });
    assistantDebug('reply.job_failed', { status: error instanceof ApiError ? error.status : undefined,
      reason: error instanceof ApiError ? error.code : 'unexpected_error' });
    if (!(error instanceof ApiError)) console.error('Assistant reply processing failed.');
  } finally {
    if (automatic) emitTyping(conversation, trigger._id, false);
    announceAssistant(conversation);
  }
}

export function queueAssistantReply(conversation, trigger) {
  if (!consentApplies(conversation, trigger)) return;
  setImmediate(() => {
    processBuyerMessage(conversation._id, trigger).catch(() => console.error('Assistant job could not start.'));
  });
}
