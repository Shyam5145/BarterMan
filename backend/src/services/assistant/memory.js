import mongoose from 'mongoose';
import { Conversation } from '../../models/Conversation.js';
import { ListingAssistant, SellerAssistant, SellerMemory } from '../../models/SellerAssistant.js';
import { lockSellerMemory, storeFinding } from './learnedMemory.js';
import { askingPrice, safeFact } from './response.js';

const batchSize = 5;
const maxItems = 25;
const faqTopics = ['details', 'instructions'];

export function replySignals(original, edited, preferences, policy) {
  if (original === edited) return [];
  const words = edited.trim().split(/\s+/).length;
  const tone = /\b(?:hey|yep|yeah|sure thing|no worries)\b/i.test(edited) ? 'casual'
    : /\b(?:kindly|certainly|please note|thank you for)\b/i.test(edited) ? 'professional'
      : words < 10 ? 'concise' : 'friendly';
  const signals = [{ kind: 'tone', value: tone }];
  const fields = {
    pickupLocation: policy.pickupLocation || preferences.pickupLocation,
    pickupTiming: preferences.pickupTiming,
  };
  for (const [kind, value] of Object.entries(fields)) {
    if (safeFact(value) && edited.toLowerCase().includes(value.toLowerCase())) signals.push({ kind, value });
  }
  return signals;
}

export function approvedFaq(topic, text) {
  const answer = safeFact(text, 300);
  return faqTopics.includes(topic) && answer ? { kind: 'faq', topic, value: answer, approved: true } : null;
}

export async function recordMemory(seller, signals, session) {
  if (!signals.length) return;
  const memory = await SellerMemory.findById(seller).session(session) ?? new SellerMemory({ _id: seller });
  memory.samples += 1;
  memory.signals.push(...signals);
  if (memory.samples >= batchSize) {
    const patterns = new Map();
    for (const signal of memory.signals) {
      const key = JSON.stringify([signal.kind, signal.value]);
      patterns.set(key, (patterns.get(key) ?? 0) + 1);
    }
    for (const [key, count] of patterns) {
      const [kind, value] = JSON.parse(key);
      if (count >= 2 && memory.items.length < maxItems && !memory.items.some((item) => item.kind === kind && item.value === value)) {
        memory.items.push({ kind, value, approved: false });
      }
    }
    memory.set({ signals: [], samples: 0 });
  }
  await memory.save({ session });
}

export async function learnFromOffer(offer, listing, action, message) {
  const asking = listing && askingPrice(listing);
  if (!asking || !message || !['accept', 'reject', 'counter'].includes(action)) return;
  const ratio = offer.amount / asking;
  const band = ratio < .4 ? 'extreme' : ratio < .65 ? 'moderate' : ratio < .9 ? 'reasonable' : 'near_asking';
  await mongoose.connection.transaction(async (session) => {
    const settings = await SellerAssistant.findById(offer.seller).session(session);
    const conversation = await Conversation.findOne({
      _id: offer.conversation, seller: offer.seller, listing: offer.listing,
    }).select('assistantConsentAt').session(session);
    if (!settings?.preferences.autoLearn || !settings.preferences.consent || !settings.learningSince ||
      !conversation?.assistantConsentAt || message.createdAt < Math.max(settings.learningSince, settings.memoryResetAt ?? 0, conversation.assistantConsentAt)) return;
    const configuration = await ListingAssistant.findOne({ _id: offer.listing, seller: offer.seller }).session(session);
    if (configuration?.preferences.learnFromChats === false ||
        message.createdAt < (configuration?.preferences.learnFromChatsSince ?? 0)) return;
    if (configuration) await ListingAssistant.updateOne({ _id: configuration._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
    await lockSellerMemory(offer.seller, session);
    await storeFinding({
      seller: offer.seller, listing: offer.listing, conversation: offer.conversation, message,
    }, { kind: 'negotiation', slot: `offer_band:${band}`, value: action, listingScoped: false }, session);
  });
}
