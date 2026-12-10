import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { loadCurrentUser, requireAuth, requireCompleteProfile } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { Conversation } from '../models/Conversation.js';
import { Listing } from '../models/Listing.js';
import { MAX_MESSAGE_LENGTH } from '../models/Message.js';
import { AssistantReply, LearnedMemory, ListingAssistant, SellerAssistant, SellerMemory } from '../models/SellerAssistant.js';
import { announceAssistant, assistantThreadState, loadAssistantContext, reviewAssistantReply } from '../services/assistant/chat.js';
import { geminiConfigured, reserveMinute } from '../services/assistant/gemini.js';
import { lockSellerMemory } from '../services/assistant/learnedMemory.js';
import { eligibleLearningText } from '../services/assistant/memoryFacts.js';
import { approvedFaq } from '../services/assistant/memory.js';
import { listingDefaults, listingPreferences, normalizeListingPreferences, productDetailKey, providedValueForMemory, sellerDefaults, sellerPreferences, tones } from '../services/assistant/preferences.js';
import { persistListingPreferences, validateListingMinimum } from '../services/assistant/listingConfiguration.js';
import { makeReply, safeFact } from '../services/assistant/response.js';
import { findParticipantConversation } from '../services/chat.js';
import { ApiError, asyncHandler } from '../utils/http.js';

export const assistantRouter = Router();
assistantRouter.use(requireAuth, loadCurrentUser, requireCompleteProfile);

const notFound = () => new ApiError(404, 'NOT_FOUND', 'This assistant record does not exist.');
function objectId(value) {
  if (!mongoose.isObjectIdOrHexString(value)) throw notFound();
  return value;
}
const memoryItems = (memory) => (memory?.items ?? []).map(({ _id, kind, value, topic, approved }) => ({
  id: String(_id), kind, value, topic, approved,
}));

async function learnedItems(seller, listing) {
  const learned = await LearnedMemory.find({ seller, ...(listing && { listing }), status: { $ne: 'deleted' } })
    .sort({ updatedAt: -1, _id: 1 }).lean();
  return learned.map(({ _id, kind, slot, listing, value, status, confidence, sources, evidence, history, referenceAt, createdAt, updatedAt, validUntil }) => ({
    id: String(_id), kind, listingId: listing ? String(listing) : null, value: value ?? '',
    status: validUntil && validUntil <= new Date() && status === 'active' ? 'outdated' : status,
    slot, confidence, learnedAt: createdAt, updatedAt, referenceAt, history,
    evidenceCount: Math.max(evidence?.length ?? 0, sources.length),
    sources: sources.map(({ message, conversation, listing: sourceListing, at, statement, buyerQuestion }) => ({
      messageId: String(message), conversationId: String(conversation), listingId: String(sourceListing), at, statement, buyerQuestion,
    })),
  }));
}

assistantRouter.get('/', asyncHandler(async (req, res) => {
  const seller = req.user._id;
  const [settings, memory, learned, [stats], [learning]] = await Promise.all([
    SellerAssistant.findById(seller).lean(),
    SellerMemory.findById(seller).lean(),
    learnedItems(seller),
    AssistantReply.aggregate([
      { $match: { seller, status: { $in: ['draft', 'sent', 'rejected'] } } },
      { $group: { _id: '$conversation', replies: { $sum: 1 }, negotiations: { $sum: { $cond: ['$negotiation', 1, 0] } } } },
      { $group: { _id: null, replies: { $sum: '$replies' }, negotiations: { $sum: '$negotiations' }, conversations: { $sum: 1 } } },
      { $project: { _id: 0 } },
    ]),
    Conversation.aggregate([
      { $match: { seller } },
      { $group: { _id: null, lastAnalysedAt: { $max: '$learningAnalysedAt' },
        pendingThreads: { $sum: { $cond: [{ $gt: ['$learningDueAt', null] }, 1, 0] } },
        retryingThreads: { $sum: { $cond: [{ $gt: ['$learningFailures', 0] }, 1, 0] } } } },
      { $project: { _id: 0 } },
    ]),
  ]);
  res.json({
    preferences: { ...sellerDefaults, ...settings?.preferences },
    memory: memoryItems(memory),
    learned,
    learning: learning ?? { pendingThreads: 0, retryingThreads: 0 },
    stats: stats ?? { replies: 0, conversations: 0, negotiations: 0 },
    available: geminiConfigured,
  });
}));

assistantRouter.put('/settings', validateBody(sellerPreferences), asyncHandler(async (req, res) => {
  await SellerAssistant.updateOne({ _id: req.user._id }, [{
    $set: {
      preferences: { $literal: req.body },
      learningSince: req.body.autoLearn ? { $ifNull: ['$learningSince', '$$NOW'] } : null,
      revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] },
      createdAt: { $ifNull: ['$createdAt', '$$NOW'] },
      updatedAt: '$$NOW',
    },
  }], { upsert: true, timestamps: false, updatePipeline: true });
  res.json({ preferences: req.body });
}));

async function ownedListing(req, session = null) {
  const listing = await Listing.findOne({ _id: objectId(req.params.id), seller: req.user._id })
    .select('listingType price rentalPrice exchangeFor').session(session);
  if (!listing) throw notFound();
  return listing;
}

assistantRouter.get('/listings/:id', asyncHandler(async (req, res) => {
  const listing = await ownedListing(req);
  const settings = await ListingAssistant.findOne({ _id: listing._id, seller: req.user._id }).lean();
  const { learnFromChatsSince: _internal, ...preferences } = { ...listingDefaults, ...settings?.preferences };
  const learned = (await learnedItems(req.user._id, listing._id)).map((item) => {
    const provided = providedValueForMemory(preferences, item);
    return { ...item, conflict: Boolean(provided && item.value && productDetailKey(provided) !== productDetailKey(item.value)) };
  });
  res.json({ preferences, learned });
}));

assistantRouter.put('/listings/:id', validateBody(listingPreferences), asyncHandler(async (req, res) => {
  const preferences = await mongoose.connection.transaction(async (session) => {
    const listing = await ownedListing(req, session);
    await Listing.updateOne({ _id: listing._id, seller: req.user._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
    return persistListingPreferences(listing, req.user._id, req.body, session);
  });
  const { learnFromChatsSince: _internal, ...publicPreferences } = preferences;
  res.json({ preferences: publicPreferences });
}));

const previewSchema = z.object({
  listingId: z.string(),
  message: z.string().trim().min(1).max(700),
  preferences: sellerPreferences.optional(),
  listingPreferences: listingPreferences.optional(),
}).strict();

assistantRouter.post('/preview', validateBody(previewSchema), asyncHandler(async (req, res) => {
  const seller = req.user._id;
  const context = await loadAssistantContext(seller, objectId(req.body.listingId));
  if (!context.listing) throw notFound();
  const preferences = req.body.preferences ?? context.preferences;
  if (!preferences.consent) throw new ApiError(403, 'ASSISTANT_CONSENT', 'Consent to Gemini processing to try the assistant.');
  await reserveMinute(seller);
  const policy = req.body.listingPreferences ? normalizeListingPreferences(req.body.listingPreferences, context.policy) : context.policy;
  validateListingMinimum(context.listing, policy, { requireMinimum: Boolean(req.body.listingPreferences) });
  const reply = await makeReply({
    ...context,
    preferences,
    policy,
    seller,
    actor: seller,
    message: req.body.message,
    variant: req.body.message.length % 3,
  });
  res.json({ reply });
}));

const memoryEdit = z.object({ value: z.string().trim().min(1).max(300), approved: z.boolean() }).strict();
assistantRouter.patch('/memory/:id', validateBody(memoryEdit), asyncHandler(async (req, res) => {
  const seller = req.user._id;
  const _id = objectId(req.params.id);
  const memory = await SellerMemory.findOne({ _id: seller, 'items._id': _id });
  const item = memory?.items.id(_id);
  if (!item) throw notFound();
  const { value, approved } = req.body;
  const valid = item.kind === 'tone' ? tones.includes(value)
    : item.kind === 'discount' ? ['small', 'moderate', 'flexible'].includes(value)
      : item.kind === 'faq' ? approvedFaq(item.topic, value)
        : safeFact(value, 150) === value;
  if (!valid) throw new ApiError(400, 'ASSISTANT_MEMORY_INVALID', 'Enter an allowed preference without private information or price commitments.');
  const result = await SellerMemory.findOneAndUpdate({ _id: seller, 'items._id': _id }, {
    $set: { 'items.$.value': value, 'items.$.approved': approved },
    $inc: { revision: 1 },
  }, { new: true });
  if (!result) throw notFound();
  res.json({ memory: memoryItems(result) });
}));

assistantRouter.delete('/memory/:id', asyncHandler(async (req, res) => {
  const _id = objectId(req.params.id);
  const memory = await SellerMemory.findOneAndUpdate({ _id: req.user._id, 'items._id': _id }, {
    $pull: { items: { _id } }, $set: { samples: 0, signals: [] }, $inc: { revision: 1 },
  }, { new: true });
  if (!memory) throw notFound();
  res.json({ memory: memoryItems(memory) });
}));

const learnedEdit = z.discriminatedUnion('action', [
  z.object({ action: z.literal('correct'), value: z.string().trim().min(3).max(300) }).strict(),
  z.object({ action: z.literal('disable') }).strict(),
  z.object({ action: z.literal('enable') }).strict(),
]);

assistantRouter.patch('/learned/:id', validateBody(learnedEdit), asyncHandler(async (req, res) => {
  const seller = req.user._id;
  await mongoose.connection.transaction(async (session) => {
    await lockSellerMemory(seller, session);
    const item = await LearnedMemory.findOne({ _id: objectId(req.params.id), seller, status: { $ne: 'deleted' } }).session(session);
    if (!item) throw notFound();
    const { action, value } = req.body;
    if (action === 'disable') {
      item.status = 'disabled';
    } else {
      const corrected = action === 'correct' ? value : item.value;
      const allowed = item.kind === 'negotiation' ? ['accept', 'reject', 'counter'].includes(corrected)
        : item.kind === 'tone' ? tones.includes(corrected)
        : item.kind === 'discount' ? ['small', 'moderate', 'flexible'].includes(corrected)
          : item.kind === 'expression' ? ['yep', 'sure thing', 'no worries', 'thanks', 'happy to help'].includes(corrected)
            : eligibleLearningText(corrected) && corrected.length <= 300;
      if (!allowed) throw new ApiError(400, 'ASSISTANT_MEMORY_INVALID', 'Enter a supported preference or a clear, non-sensitive fact.');
      if (action === 'correct' && item.value && item.value !== corrected) {
        item.history.push({ value: item.value, referenceAt: item.referenceAt, message: item.sources[0]?.message, supersededAt: new Date() });
        item.referenceAt = item.slot === 'detail:product_age' ? new Date() : undefined;
      }
      item.set({
        value: corrected, confidence: 'seller_verified', validUntil: undefined,
        status: action === 'correct' && item.status === 'disabled' ? 'disabled' : 'verified',
      });
    }
    await item.save({ session });
  });
  res.json({ learned: await learnedItems(seller) });
}));

assistantRouter.delete('/learned/:id', asyncHandler(async (req, res) => {
  const seller = req.user._id;
  await mongoose.connection.transaction(async (session) => {
    await lockSellerMemory(seller, session);
    const result = await LearnedMemory.updateOne({ _id: objectId(req.params.id), seller, status: { $ne: 'deleted' } }, {
      $set: { status: 'deleted', sources: [], evidence: [], history: [] },
      $unset: { value: '', confidence: '', validUntil: '', referenceAt: '' },
    }, { session });
    if (!result.matchedCount) throw notFound();
  });
  res.json({ learned: await learnedItems(seller) });
}));

assistantRouter.delete('/learned', asyncHandler(async (req, res) => {
  const seller = req.user._id;
  await mongoose.connection.transaction(async (session) => {
    await SellerAssistant.updateOne({ _id: seller }, {
      $setOnInsert: { preferences: sellerDefaults },
      $set: { memoryResetAt: new Date() },
      $inc: { revision: 1 },
    }, { upsert: true, session });
    await LearnedMemory.deleteMany({ seller }, { session });
    await SellerMemory.deleteOne({ _id: seller }, { session });
  });
  res.json({ learned: [], memory: [] });
}));

assistantRouter.get('/conversations/:id', asyncHandler(async (req, res) => {
  const conversation = await findParticipantConversation(req.params.id, req.user);
  res.json(await assistantThreadState(conversation, conversation.roleOf(req.user._id)));
}));

const controlsSchema = z.union([
  z.object({ consent: z.boolean() }).strict(),
  z.object({ paused: z.boolean() }).strict(),
]);
assistantRouter.patch('/conversations/:id', validateBody(controlsSchema), asyncHandler(async (req, res) => {
  const conversation = await findParticipantConversation(req.params.id, req.user);
  const role = conversation.roleOf(req.user._id);
  const consentChange = 'consent' in req.body;
  if (consentChange ? role !== 'buyer' : role !== 'seller') throw notFound();
  const filter = consentChange
    ? { buyer: req.user._id, assistantConsentAt: req.body.consent ? null : { $ne: null } }
    : { seller: req.user._id, assistantPaused: req.body.paused ? { $ne: true } : true };
  const updated = await Conversation.findOneAndUpdate({ _id: conversation._id, ...filter }, {
    $set: consentChange ? { assistantConsentAt: req.body.consent ? new Date() : null } : { assistantPaused: req.body.paused },
    $inc: { assistantVersion: 1 },
  }, { new: true });
  if (updated) announceAssistant(updated, { both: consentChange });
  res.json(await assistantThreadState(updated ?? await Conversation.findById(conversation._id), role));
}));

const reviewSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), text: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH).optional(), remember: z.boolean().optional() }).strict(),
  z.object({ action: z.literal('reject') }).strict(),
]);
assistantRouter.post('/conversations/:id/replies/:replyId', validateBody(reviewSchema), asyncHandler(async (req, res) => {
  const conversation = await findParticipantConversation(req.params.id, req.user);
  if (conversation.roleOf(req.user._id) !== 'seller') throw notFound();
  await reviewAssistantReply(conversation, req.user._id, objectId(req.params.replyId), req.body);
  res.json(await assistantThreadState(await Conversation.findById(conversation._id), 'seller'));
}));
