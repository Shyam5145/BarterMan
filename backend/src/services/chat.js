import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { eligibleExchangeText } from './assistant/memoryFacts.js';
import { Conversation } from '../models/Conversation.js';
import { SELLER_PUBLIC_FIELDS } from '../models/Listing.js';
import { Message } from '../models/Message.js';
import { emitToUser } from '../realtime/socket.js';
import { ApiError } from '../utils/http.js';

const LISTING_SUMMARY_FIELDS = 'title images status listingType price rentalPrice rentalDuration';
const PREVIEW_LENGTH = 300;
const notFound = () => new ApiError(404, 'CONVERSATION_NOT_FOUND', "This conversation doesn't exist.");

const DETAILS = [
  { path: 'buyer', select: SELLER_PUBLIC_FIELDS },
  { path: 'seller', select: SELLER_PUBLIC_FIELDS },
  { path: 'listing', select: LISTING_SUMMARY_FIELDS },
];
/** Works on a query or a document (a document's populate returns a promise). */
export const withDetails = (queryOrDocument) => queryOrDocument.populate(DETAILS);

function publicUser(user) {
  if (!user?._id) return { id: String(user ?? ''), name: 'Barterman student', avatarUrl: '', college: '', course: '', year: '' };
  return {
    id: String(user._id),
    name: user.name || 'Barterman student',
    avatarUrl: user.avatarUrl ?? '',
    college: user.college ?? '',
    course: user.course ?? '',
    year: user.year ?? '',
  };
}

export function primaryImage(images = []) {
  return (images.find((image) => image.isPrimary) ?? images[0])?.url ?? '';
}

/** A conversation as the given participant sees it (their unread count, the other person). */
export function serializeConversation(conversation, viewerId) {
  const role = conversation.roleOf(viewerId);
  const other = role === 'buyer' ? conversation.seller : conversation.buyer;
  const listing = conversation.listing?._id ? conversation.listing : null;
  const { lastMessage } = conversation;
  return {
    id: String(conversation._id),
    role,
    assistantConsent: Boolean(conversation.assistantConsentAt),
    ...(role === 'seller' ? { assistantPaused: Boolean(conversation.assistantPaused) } : {}),
    listing: {
      id: String(listing?._id ?? conversation.listing ?? ''),
      title: listing?.title || conversation.listingTitle || 'Listing',
      imageUrl: (listing && primaryImage(listing.images)) || conversation.listingImageUrl,
      /** null when the listing has been deleted. */
      status: listing?.status ?? null,
      listingType: listing?.listingType ?? null,
      price: listing?.price ?? null,
      rentalPrice: listing?.rentalPrice ?? null,
      rentalDuration: listing?.rentalDuration ?? null,
    },
    otherUser: publicUser(other),
    lastMessage: lastMessage?.createdAt
      ? { text: lastMessage.text, senderId: String(lastMessage.sender), createdAt: lastMessage.createdAt }
      : null,
    lastMessageAt: conversation.lastMessageAt,
    unreadCount: role === 'seller' ? conversation.sellerUnread : conversation.buyerUnread,
    /** When the other person last read the thread; drives "Seen" on outgoing messages. */
    otherLastReadAt: role === 'seller' ? conversation.buyerLastReadAt : conversation.sellerLastReadAt,
    createdAt: conversation.createdAt,
  };
}

export async function findParticipantConversation(id, user, { details = false } = {}) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const query = Conversation.findOne({ _id: id, $or: [{ buyer: user._id }, { seller: user._id }] });
  const conversation = await (details ? withDetails(query) : query);
  if (!conversation) throw notFound();
  return conversation;
}

export async function unreadTotal(userId) {
  const [result] = await Conversation.aggregate([
    { $match: { $or: [{ buyer: userId }, { seller: userId }] } },
    {
      $group: {
        _id: null,
        total: { $sum: { $cond: [{ $eq: ['$buyer', userId] }, '$buyerUnread', '$sellerUnread'] } },
      },
    },
  ]);
  return result?.total ?? 0;
}

export async function pushUnreadCount(userId) {
  emitToUser(userId, 'unread:count', { total: await unreadTotal(new mongoose.Types.ObjectId(String(userId))) });
}

/** Persist a message and update the inbox. An assistant send runs in a transaction with its draft. */
export async function saveMessage(existing, senderId, text, { clientId, offer, assistant = false, assistantEdited = false, session } = {}) {
  const role = existing.roleOf(senderId);
  if (!role) throw notFound();
  const otherRole = role === 'buyer' ? 'seller' : 'buyer';
  const otherId = existing[otherRole]?._id ?? existing[otherRole];
  const scope = { conversation: existing._id, sender: senderId };
  // Queue metadata with the existing writes. The worker checks the seller opt-in
  // and its start date before reading or sharing any candidate messages.
  const learningCandidate = role === 'seller' && (!assistant || assistantEdited) && !offer &&
    existing.assistantConsentAt && eligibleExchangeText(text);
  let saved;
  try {
    saved = new Message({ ...scope, text, ...(clientId ? { clientId } : {}), offer, assistant, assistantEdited, ...(learningCandidate ? { learningCandidate: true } : {}) });
    await saved.save({ session });
  } catch (error) {
    if (error.code !== 11000 || !clientId || session) throw error;
    const previous = await Message.findOne({ ...scope, clientId });
    if (!previous) throw error;
    const conversation = await Conversation.findById(existing._id);
    return { saved: previous, conversation, senderId, otherId, clientId, created: false };
  }

  const now = saved.createdAt;
  const conversation = await Conversation.findByIdAndUpdate(existing._id, {
    $set: {
      lastMessage: { text: saved.text.slice(0, PREVIEW_LENGTH), sender: senderId, createdAt: now },
      lastMessageAt: now,
      lastMessageId: saved._id,
      ...(!assistant ? { [`${role}Unread`]: 0, [`${role}LastReadAt`]: now } : {}),
      ...(learningCandidate ? { learningDueAt: new Date(now.getTime() + env.assistantLearning.idleMs) } : {}),
    },
    $inc: {
      [`${otherRole}Unread`]: 1,
      ...(role === 'seller' && !assistant ? { assistantVersion: 1 } : {}),
      ...(learningCandidate ? { learningPending: 1 } : {}),
    },
  }, { new: true, session });
  return { saved, conversation, senderId, otherId, clientId, created: true };
}

export async function publishMessage(result) {
  const { saved, senderId, otherId, clientId, created } = result;
  result.conversation.$session(null);
  const conversation = await withDetails(result.conversation);
  const message = saved.toJSON();
  const payload = { conversation: serializeConversation(conversation, senderId), message };
  if (created) {
    emitToUser(senderId, 'message:new', { ...payload, clientId });
    emitToUser(otherId, 'message:new', { conversation: serializeConversation(conversation, otherId), message });
    Promise.all([pushUnreadCount(otherId), pushUnreadCount(senderId)]).catch(() => {
      console.error('Chat unread count broadcast failed.');
    });
  }
  return payload;
}

export async function postMessage(existing, senderId, text, clientId, offer) {
  const result = await mongoose.connection.transaction((session) =>
    saveMessage(existing, senderId, text, { clientId, offer, session })
  ).catch(async (error) => {
    if (error.code !== 11000 || !clientId) throw error;
    const saved = await Message.findOne({ conversation: existing._id, sender: senderId, clientId });
    if (!saved) throw error;
    return { saved, conversation: await Conversation.findById(existing._id), senderId, created: false };
  });
  return { ...result, payload: await publishMessage(result) };
}
