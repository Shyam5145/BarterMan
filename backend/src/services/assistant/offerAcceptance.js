import { Listing } from '../../models/Listing.js';
import { Offer } from '../../models/Offer.js';
import { ListingAssistant, SellerAssistant } from '../../models/SellerAssistant.js';
import { isUserOnline } from '../../realtime/socket.js';
import { saveMessage } from '../chat.js';
import { offerAcceptanceFields } from '../offerReceipts.js';

export function eligibleAutomaticOffer({ listing, policy, seller, conversation, offer, trigger, online }) {
  const threshold = policy?.autoAcceptThreshold ?? policy?.minPrice;
  return Boolean(listing && policy?.enabled && policy.autoAccept === true &&
    seller?.enabled && seller.consent && ['automatic', 'offline'].includes(seller.mode) && !policy.negotiationInstructions &&
    !(seller.mode === 'offline' && online) && !conversation.assistantPaused &&
    conversation.assistantConsentAt && trigger.createdAt >= conversation.assistantConsentAt &&
    listing.status === 'active' && listing.listingType === 'for_sale' && !listing.assistantAcceptedOffer &&
    offer.status === 'pending' && String(offer.listing) === String(listing._id) &&
    String(offer.conversation) === String(conversation._id) &&
    String(offer.buyer) === String(conversation.buyer) && String(offer.seller) === String(listing.seller) &&
    trigger.offer?.event === 'offer' && String(trigger.offer.id) === String(offer._id) &&
    String(conversation.lastMessageId) === String(trigger._id) && String(trigger.sender) === String(offer.buyer) &&
    Number.isInteger(policy.minPrice) && policy.minPrice > 0 && Number.isInteger(threshold) &&
    threshold >= policy.minPrice && threshold <= listing.price &&
    Number.isInteger(offer.amount) && offer.amount >= threshold);
}

// The caller holds the listing write lock for this transaction. Manual acceptance
// and offer replacement take the same lock.
export async function autoAcceptFormalOffer({ listing, conversation, offer, trigger, session }) {
  const scope = { _id: listing._id, seller: conversation.seller };
  const settings = await ListingAssistant.findOne(scope).session(session);
  if (!settings?.preferences.autoAccept) return null;
  const seller = await SellerAssistant.findById(conversation.seller).session(session);
  const online = seller?.preferences.mode === 'offline' && await isUserOnline(conversation.seller);
  if (!eligibleAutomaticOffer({ listing, policy: settings.preferences, seller: seller?.preferences, conversation, offer, trigger, online })) return null;
  if (await Offer.exists({ listing: listing._id, status: 'accepted' }).session(session)) return null;
  // Serialize with edits to both preference records before committing a deal.
  await ListingAssistant.updateOne(scope, { $inc: { __v: 1 } }, { session, timestamps: false });
  await SellerAssistant.updateOne({ _id: seller._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
  const accepted = await Offer.updateOne({ _id: offer._id, status: 'pending' }, {
    $set: { ...await offerAcceptanceFields({ offer, listing, session }), acceptedByAssistant: true },
  }, { session });
  if (!accepted.modifiedCount) return null;
  await Listing.updateOne(scope, { $set: { status: 'pending', assistantAcceptedOffer: offer._id } }, { session });
  const amount = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(offer.amount);
  return saveMessage(conversation, conversation.seller,
    `The AI Seller Assistant accepted the offer of ${amount}. Please arrange pickup with the seller.`, {
      assistant: true, offer: { id: offer._id, event: 'accepted', amount: offer.amount }, session,
    });
}
