import { ListingAssistant } from '../../models/SellerAssistant.js';
import { ApiError } from '../../utils/http.js';
import { normalizeListingPreferences } from './preferences.js';

export function validateListingMinimum(listing, preferences, { requireMinimum = true } = {}) {
  const { minPrice, minRentalPrice } = preferences;
  if ((minPrice != null && (!Number.isInteger(minPrice) || minPrice <= 0 || !listing.price || minPrice > listing.price)) ||
      (minRentalPrice != null && (!Number.isInteger(minRentalPrice) || minRentalPrice <= 0 || !listing.rentalPrice || minRentalPrice > listing.rentalPrice))) {
    throw new ApiError(400, 'ASSISTANT_MINIMUM', 'A minimum must be at or below the corresponding listing price or rental rate.');
  }
  const pricedSale = listing.listingType !== 'for_rent' && (listing.price > 0 || !listing.exchangeFor);
  if (requireMinimum && preferences.enabled && pricedSale && minPrice == null) {
    throw new ApiError(400, 'ASSISTANT_MINIMUM', 'Enter a private minimum selling price to enable the assistant.');
  }
  if (preferences.autoAccept) {
    const threshold = preferences.autoAcceptThreshold ?? minPrice;
    if (!preferences.enabled || !pricedSale || !listing.price || minPrice == null || !Number.isInteger(threshold) || threshold < minPrice || threshold > listing.price) {
      throw new ApiError(400, 'ASSISTANT_AUTO_ACCEPT', 'To auto-accept sale offers, enable the assistant and set a threshold between the minimum and the listing price.');
    }
  }
}

export async function persistListingPreferences(listing, seller, preferences, session) {
  validateListingMinimum(listing, preferences);
  const scope = { _id: listing._id, seller };
  const previous = await ListingAssistant.findOne(scope).session(session ?? null).lean();
  const normalized = normalizeListingPreferences(preferences, previous?.preferences);
  if (normalized.learnFromChats === false || previous?.preferences.learnFromChats === false) {
    normalized.learnFromChatsSince = new Date();
  } else if (previous?.preferences.learnFromChatsSince) {
    normalized.learnFromChatsSince = previous.preferences.learnFromChatsSince;
  }
  await ListingAssistant.updateOne(scope, { $set: { preferences: normalized }, $inc: { revision: 1 } }, { upsert: true, session });
  return normalized;
}
