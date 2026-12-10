import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

const settingsSchema = new mongoose.Schema({
  _id: { type: ObjectId, ref: 'User' },
  preferences: { type: Mixed, required: true },
  revision: { type: Number, default: 0 },
  learningSince: Date,
  memoryResetAt: Date,
}, { timestamps: true });

const listingSettingsSchema = new mongoose.Schema({
  _id: { type: ObjectId, ref: 'Listing' },
  seller: { type: ObjectId, ref: 'User', required: true },
  preferences: { type: Mixed, required: true },
  revision: { type: Number, default: 0 },
}, { timestamps: true });

const replySchema = new mongoose.Schema({
  // One job and at most one AI message per saved buyer message.
  _id: { type: ObjectId, ref: 'Message' },
  conversation: { type: ObjectId, ref: 'Conversation', required: true },
  seller: { type: ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['generating', 'draft', 'sent', 'rejected', 'superseded', 'failed'], required: true },
  text: String,
  fingerprint: String,
  negotiation: Boolean,
  topic: String,
  version: Number,
  expiresAt: { type: Date, expires: 0 },
}, { timestamps: true });
replySchema.index({ seller: 1, status: 1 });
replySchema.index({ conversation: 1, createdAt: -1 });

const preferenceSchema = new mongoose.Schema({
  kind: { type: String, enum: ['tone', 'pickupLocation', 'pickupTiming', 'discount', 'faq'], required: true },
  value: { type: String, required: true },
  topic: String,
  approved: { type: Boolean, default: false },
});
const memorySchema = new mongoose.Schema({
  _id: { type: ObjectId, ref: 'User' },
  items: [preferenceSchema],
  // Signals contain categories or seller-configured values instead of chat transcripts.
  signals: [new mongoose.Schema({ kind: String, value: String }, { _id: false })],
  samples: { type: Number, default: 0 },
  revision: { type: Number, default: 0 },
}, { timestamps: true });

const quotaSchema = new mongoose.Schema({
  _id: String,
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export const SellerAssistant = mongoose.model('SellerAssistant', settingsSchema);
export const ListingAssistant = mongoose.model('ListingAssistant', listingSettingsSchema);
export const AssistantReply = mongoose.model('AssistantReply', replySchema);
export const SellerMemory = mongoose.model('SellerMemory', memorySchema);
export const AssistantQuota = mongoose.model('AssistantQuota', quotaSchema);

const learnedMemorySchema = new mongoose.Schema({
  seller: { type: ObjectId, ref: 'User', required: true },
  listing: { type: ObjectId, ref: 'Listing', default: null },
  kind: { type: String, required: true },
  slot: { type: String, required: true },
  value: String,
  status: { type: String, enum: ['active', 'learning', 'verified', 'disabled', 'deleted', 'outdated'], required: true },
  confidence: { type: String, enum: ['explicit', 'recurring', 'seller_verified', 'insufficient'] },
  sources: [{
    _id: false,
    message: { type: ObjectId, ref: 'Message', required: true },
    conversation: { type: ObjectId, ref: 'Conversation', required: true },
    listing: { type: ObjectId, ref: 'Listing', required: true },
    at: { type: Date, required: true },
    statement: String,
    buyerQuestion: String,
    buyerMessage: { type: ObjectId, ref: 'Message' },
  }],
  // One bounded candidate per general preference until it recurs across listings.
  evidence: [{
    _id: false,
    value: String,
    message: { type: ObjectId, ref: 'Message' },
    conversation: { type: ObjectId, ref: 'Conversation' },
    listing: { type: ObjectId, ref: 'Listing' },
    at: Date,
  }],
  validUntil: Date,
  referenceAt: Date,
  history: [{
    _id: false,
    value: String,
    referenceAt: Date,
    message: { type: ObjectId, ref: 'Message' },
    supersededAt: Date,
  }],
}, { timestamps: true });
learnedMemorySchema.index({ seller: 1, listing: 1, slot: 1 }, { unique: true });

export const LearnedMemory = mongoose.model('LearnedMemory', learnedMemorySchema);
