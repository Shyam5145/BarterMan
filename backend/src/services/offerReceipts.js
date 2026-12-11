import { User } from '../models/User.js';

// Write the receipt snapshot in the same transaction as the accepted offer.
export async function offerAcceptanceFields({ offer, listing, session }) {
  const people = await User.find({ _id: { $in: [offer.buyer, offer.seller] } }).select('name').session(session).lean();
  const name = (id) => people.find((person) => person._id.equals(id))?.name || 'BarterMan student';
  return {
    status: 'accepted',
    respondedAt: new Date(),
    receipt: {
      product: listing.title,
      sellerName: name(offer.seller),
      buyerName: name(offer.buyer),
      listingPrice: (listing.listingType === 'for_rent' ? listing.rentalPrice : listing.price) ?? null,
      viewedAt: null,
      dismissedAt: null,
    },
  };
}
