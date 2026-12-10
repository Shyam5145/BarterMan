import { Router } from 'express';
import mongoose from 'mongoose';
import { loadCurrentUser, optionalUser, requireAuth, requireCompleteProfile } from '../middleware/auth.js';
import { listingForm } from '../middleware/upload.js';
import { validateBody } from '../middleware/validate.js';
import { Listing, PRIVATE_STATUSES, SELLER_PUBLIC_FIELDS } from '../models/Listing.js';
import { SavedListing } from '../models/SavedListing.js';
import { destroyImages, uploadListingImages } from '../services/images.js';
import { ApiError, asyncHandler } from '../utils/http.js';
import { listingInputSchema, listingQuerySchema, listingStatusSchema } from '../validators/listing.js';
import { ListingAssistant } from '../models/SellerAssistant.js';
import { persistListingPreferences, validateListingMinimum } from '../services/assistant/listingConfiguration.js';

export const listingsRouter = Router();

const SORTS = {
  newest: { publishedAt: -1, createdAt: -1 },
  price_asc: { displayPrice: 1, createdAt: -1 },
  price_desc: { displayPrice: -1, createdAt: -1 },
};

// MongoDB sorts null before numbers, so exchange-only listings (no price) would lead
// "low to high". Rank unpriced listings last in both directions instead.
async function priceSorted(filter, order, skip, limit) {
  const rows = await Listing.aggregate([
    { $match: filter },
    { $addFields: { unpriced: { $cond: [{ $gt: ['$displayPrice', 0] }, 0, 1] } } },
    { $sort: { unpriced: 1, ...order } },
    { $skip: skip },
    { $limit: limit },
    { $project: { unpriced: 0 } },
  ]);
  return Listing.populate(rows.map((row) => Listing.hydrate(row)), { path: 'seller', select: SELLER_PUBLIC_FIELDS });
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const notFound = () => new ApiError(404, 'LISTING_NOT_FOUND', "This listing doesn't exist or is no longer available.");

function serialize(listing, viewer) {
  const isOwner = Boolean(viewer && listing.seller?._id?.equals?.(viewer._id));
  return { ...listing.toJSON(), isOwner };
}

async function findOwnedListing(id, user) {
  if (!mongoose.isValidObjectId(id)) throw notFound();
  const listing = await Listing.findOne({ _id: id, seller: user._id }).select('+assistantAcceptedOffer');
  if (!listing) throw notFound();
  return listing;
}

/**
 * Turns the ordered image references from the form into stored images, uploading new files.
 * Everything is checked before anything is uploaded, so a bad request uploads nothing.
 */
async function resolveImages({ refs, primaryIndex, files, existing, userId }) {
  const existingById = new Map(existing.map((image) => [image.publicId, image]));
  const seenIds = new Set();
  const usedFiles = new Set();

  for (const ref of refs) {
    if ('publicId' in ref) {
      if (!existingById.has(ref.publicId) || seenIds.has(ref.publicId)) {
        throw new ApiError(400, 'INVALID_IMAGES', 'One of the photos does not belong to this listing.');
      }
      seenIds.add(ref.publicId);
    } else {
      if (ref.newFileIndex >= files.length || usedFiles.has(ref.newFileIndex)) {
        throw new ApiError(400, 'INVALID_IMAGES', 'The uploaded photos did not match the listing photos.');
      }
      usedFiles.add(ref.newFileIndex);
    }
  }
  if (usedFiles.size !== files.length) {
    throw new ApiError(400, 'INVALID_IMAGES', 'The uploaded photos did not match the listing photos.');
  }

  const uploaded = await uploadListingImages(files, userId);
  const primary = primaryIndex < refs.length ? primaryIndex : 0;
  const images = refs.map((ref, index) => {
    const source = 'publicId' in ref ? existingById.get(ref.publicId) : uploaded[ref.newFileIndex];
    const { url, publicId, width, height } = source;
    return { url, publicId, width, height, isPrimary: index === primary };
  });
  const removedIds = existing.filter((image) => !seenIds.has(image.publicId)).map((image) => image.publicId);
  return { images, uploadedIds: uploaded.map((image) => image.publicId), removedIds };
}

// Public browse and search. Only active listings appear.
listingsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const parsed = listingQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? 'Invalid search.');
    const { q, type, category, campus, sort, page, limit } = parsed.data;

    const filter = { status: 'active' };
    if (type) filter.listingType = type === 'rent' ? 'for_rent' : 'for_sale';
    if (category) filter.category = category;
    if (campus) filter.campus = campus;
    if (q) {
      const pattern = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ title: pattern }, { description: pattern }, { category: pattern }];
    }

    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      sort === 'newest'
        ? Listing.find(filter).sort(SORTS.newest).skip(skip).limit(limit).populate('seller', SELLER_PUBLIC_FIELDS)
        : priceSorted(filter, SORTS[sort], skip, limit),
      Listing.countDocuments(filter),
    ]);

    res.json({ items: items.map((item) => serialize(item, null)), total, page, limit, hasMore: page * limit < total });
  }),
);

// Listing detail. Drafts and archived listings are visible only to their owner.
listingsRouter.get(
  '/:id',
  optionalUser,
  asyncHandler(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw notFound();
    const listing = await Listing.findById(req.params.id).populate('seller', SELLER_PUBLIC_FIELDS);
    if (!listing || !listing.seller) throw notFound();

    const result = serialize(listing, req.user);
    if (PRIVATE_STATUSES.includes(listing.status) && !result.isOwner) throw notFound();
    if (!result.isOwner && listing.status === 'active') {
      await Listing.updateOne({ _id: listing._id }, { $inc: { views: 1 } });
    }
    res.json({ listing: result });
  }),
);

// Create a listing (multipart: `data` JSON + `photos` files).
listingsRouter.post(
  '/',
  requireAuth,
  loadCurrentUser,
  requireCompleteProfile,
  listingForm,
  validateBody(listingInputSchema),
  asyncHandler(async (req, res) => {
    const { images: refs, primaryIndex, assistant, ...fields } = req.body;
    if (assistant) validateListingMinimum(fields, assistant);
    const { images, uploadedIds } = await resolveImages({
      refs,
      primaryIndex,
      files: req.files ?? [],
      existing: [],
      userId: req.user.id,
    });

    try {
      const listing = new Listing({ ...fields, images, seller: req.user._id, campus: req.user.college });
      if (assistant) {
        await mongoose.connection.transaction(async (session) => {
          await listing.save({ session });
          await persistListingPreferences(listing, req.user._id, assistant, session);
        });
      } else await listing.save();
      await listing.populate('seller', SELLER_PUBLIC_FIELDS);
      res.status(201).json({ listing: serialize(listing, req.user) });
    } catch (error) {
      await destroyImages(uploadedIds);
      throw error;
    }
  }),
);

// Replace a listing's details and photos. Photos removed from the listing are deleted from Cloudinary.
listingsRouter.put(
  '/:id',
  requireAuth,
  loadCurrentUser,
  requireCompleteProfile,
  listingForm,
  validateBody(listingInputSchema),
  asyncHandler(async (req, res) => {
    const listing = await findOwnedListing(req.params.id, req.user);
    const { images: refs, primaryIndex, assistant, ...fields } = req.body;
    if (assistant) validateListingMinimum(fields, assistant);
    const { images, uploadedIds, removedIds } = await resolveImages({
      refs,
      primaryIndex,
      files: req.files ?? [],
      existing: listing.images,
      userId: req.user.id,
    });

    try {
      await mongoose.connection.transaction(async (session) => {
        const current = await Listing.findOneAndUpdate({ _id: listing._id, seller: req.user._id },
          { $inc: { __v: 1 } }, { session, new: true, timestamps: false }).select('+assistantAcceptedOffer');
        if (!current) throw notFound();
        current.set({ ...fields, ...(current.assistantAcceptedOffer && { status: current.status }), images, campus: req.user.college });
        if (!assistant) {
          const config = await ListingAssistant.findOne({ _id: current._id, seller: req.user._id }).session(session).lean();
          if (config) validateListingMinimum(current, config.preferences, { requireMinimum: false });
        }
        await current.save({ session });
        if (assistant) await persistListingPreferences(current, req.user._id, assistant, session);
      });
    } catch (error) {
      await destroyImages(uploadedIds);
      throw error;
    }
    await destroyImages(removedIds);
    const saved = await Listing.findById(listing._id).populate('seller', SELLER_PUBLIC_FIELDS);
    res.json({ listing: serialize(saved, req.user) });
  }),
);

// Seller Hub status actions: mark sold, rented, exchanged, archived, or back to active.
listingsRouter.patch(
  '/:id/status',
  requireAuth,
  loadCurrentUser,
  validateBody(listingStatusSchema),
  asyncHandler(async (req, res) => {
    const listing = await findOwnedListing(req.params.id, req.user);
    if (req.body.status === 'active' && !listing.publishedAt) {
      throw new ApiError(400, 'NOT_PUBLISHED', 'Open the listing and publish it to make it active.');
    }
    const completed = ['sold', 'rented'].includes(req.body.status);
    const updated = await Listing.findOneAndUpdate({
      _id: listing._id, seller: req.user._id, ...(!completed && { assistantAcceptedOffer: null }),
    }, {
      $set: { status: req.body.status },
      ...(completed && { $unset: { assistantAcceptedOffer: '' } }),
    }, { new: true }).populate('seller', SELLER_PUBLIC_FIELDS);
    if (!updated) {
      throw new ApiError(409, 'LISTING_RESERVED', 'This listing has an accepted offer.');
    }
    res.json({ listing: serialize(updated, req.user) });
  }),
);

listingsRouter.delete(
  '/:id',
  requireAuth,
  loadCurrentUser,
  asyncHandler(async (req, res) => {
    const listing = await findOwnedListing(req.params.id, req.user);
    await listing.deleteOne();
    await ListingAssistant.deleteOne({ _id: listing._id, seller: req.user._id });
    await SavedListing.deleteMany({ listing: listing._id });
    await destroyImages(listing.images.map((image) => image.publicId));
    res.status(204).end();
  }),
);
