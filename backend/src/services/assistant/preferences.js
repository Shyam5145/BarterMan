import { z } from 'zod';
import { MAX_OFFER_AMOUNT } from '../../models/Offer.js';
import { campusCalendarDate } from './productAge.js';

export const tones = ['friendly', 'casual', 'professional', 'concise'];
export const topics = ['availability', 'condition', 'details', 'pickup', 'timing', 'delivery', 'instructions', 'price', 'exchange'];
const text = (max) => z.string().trim().max(max).default('');
const minimum = z.number().int().min(1).max(MAX_OFFER_AMOUNT).nullable().default(null);
const date = z.union([z.literal(''), z.iso.date()]).default('');
const knowledgeFields = {
  age: text(60), ageAsOf: date, purchasedOn: date, description: text(800), specifications: text(600),
  condition: text(200), usage: text(400), story: text(1200), reason: text(300), damage: text(400),
  repairs: text(400), packaging: text(250), accessories: text(400), warranty: text(400),
  warrantyAsOf: date, receipt: text(250), purchasePrice: minimum, additional: text(500),
  custom: z.array(z.object({ key: z.string().trim().min(1).max(60), value: z.string().trim().min(1).max(300) }).strict())
    .max(20).default([]).refine((items) => new Set(items.map(({ key }) => key.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim())).size === items.length,
      'Use a different name for each custom detail.'),
};
const productKnowledge = z.object(knowledgeFields).strict().superRefine((value, ctx) => {
  const today = campusCalendarDate();
  for (const field of ['purchasedOn', 'ageAsOf', 'warrantyAsOf']) {
    if (value[field] > today) ctx.addIssue({ code: 'custom', path: [field], message: 'Enter today’s date or an earlier date.' });
  }
});

export const sellerPreferences = z.object({
  enabled: z.boolean().default(false),
  consent: z.boolean().default(false),
  autoLearn: z.boolean().default(false),
  mode: z.enum(['manual', 'offline', 'automatic']).default('manual'),
  tone: z.enum(tones).nullable().default(null),
  instructions: text(600),
  pickupLocation: text(150),
  pickupTiming: text(150),
  delivery: z.enum(['unspecified', 'pickup', 'delivery', 'either']).default('unspecified'),
  negotiate: z.boolean().default(false),
}).strict().refine((data) => (!data.enabled && !data.autoLearn) || data.consent, { message: 'Consent to Gemini processing before enabling the assistant or automatic learning.' });

export const listingPreferences = z.object({
  enabled: z.boolean().default(false),
  minPrice: minimum,
  minRentalPrice: minimum,
  negotiable: z.boolean().default(false),
  autoAccept: z.boolean().default(false),
  autoAcceptThreshold: minimum,
  learnFromChats: z.boolean().default(true),
  productNotes: text(3000),
  productNotesAsOf: date,
  pickupLocation: text(150),
  availability: text(200),
  productInfo: text(600),
  buyerInstructions: text(450),
  pickupTiming: text(150),
  delivery: z.enum(['unspecified', 'pickup', 'delivery', 'either']).default('unspecified'),
  negotiationInstructions: text(450),
  productInstructions: text(450),
  knowledge: productKnowledge.default(() => productKnowledge.parse({})),
}).strict();

export const sellerDefaults = sellerPreferences.parse({});
export const listingDefaults = listingPreferences.parse({});

export function normalizeListingPreferences(preferences, previous = listingDefaults, today = campusCalendarDate()) {
  const knowledge = { ...preferences.knowledge };
  for (const [field, reference] of [['age', 'ageAsOf'], ['warranty', 'warrantyAsOf']]) {
    const old = previous.knowledge ?? {};
    knowledge[reference] = !knowledge[field] ? '' :
      (knowledge[field] !== old[field] && knowledge[reference] === old[reference] ? '' : knowledge[reference]) ||
      (knowledge[field] === old[field] && old[reference]) || today;
  }
  return { ...preferences, knowledge, productNotesAsOf: !preferences.productNotes ? '' :
    (preferences.productNotes === previous.productNotes && previous.productNotesAsOf) || today };
}

export const productDetailKey = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '');

export function providedValueForMemory(policy, item) {
  const k = policy.knowledge ?? {};
  const key = item.slot?.split(':')[1];
  if (item.kind === 'condition') {
    return /\b(?:scratch\w*|dent\w*|damage\w*|defect\w*|scuff\w*|wear)\b/i.test(item.value ?? '') ? k.damage : k.condition;
  }
  if (item.kind === 'pickupLocation') return policy.pickupLocation;
  if (item.kind === 'pickupTiming') return policy.pickupTiming;
  if (item.kind === 'delivery') return policy.delivery === 'unspecified' ? '' : policy.delivery;
  if (['charger', 'cable', 'case', 'stand', 'accessory'].includes(key)) {
    const pattern = key === 'charger' ? /\b(?:chargers?|power adapters?)\b/i : new RegExp(`\\b${key === 'accessory' ? 'accessor' : key}`, 'i');
    return pattern.test(k.accessories ?? '') ? k.accessories : '';
  }
  return ({ product_age: k.age || k.purchasedOn, box: k.packaging, warranty: k.warranty,
    receipt: k.receipt, damage: k.damage, reason: k.reason })[key] ||
    k.custom?.find(({ key: name }) => productDetailKey(name) === key)?.value;
}
