import { LearnedMemory, SellerAssistant } from '../../models/SellerAssistant.js';
import { memoryLifetime } from './memoryFacts.js';

const windowMs = 180 * 86400000;

function addSource(sources, source, limit) {
  return [source, ...sources.filter((entry) => String(entry.message) !== String(source.message))].slice(0, limit);
}

function evidenceKey(kind, value) {
  let text = value.toLowerCase().replace(/[^\p{L}\d :]/gu, ' ');
  if (kind === 'pickupTiming') text = text.replace(/during college(?: hours)?/g, 'during college hours');
  if (['pickupTiming', 'pickupLocation', 'delivery'].includes(kind)) {
    text = text.replace(/\b(?:usually|typically|normally|generally|always|we|i|my|the)\b/g, ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}

export async function lockSellerMemory(seller, session) {
  // Replies, corrections, settings updates and background writes share this lock.
  await SellerAssistant.updateOne({ _id: seller }, { $inc: { __v: 1 } }, { session, timestamps: false });
}

export async function storeFinding({ seller, listing, conversation, message }, finding, session, verified = false) {
  const scope = { seller, listing: finding.listingScoped ? listing : null, slot: finding.slot };
  const record = await LearnedMemory.findOne(scope).session(session) ?? new LearnedMemory(scope);
  if (!verified && ['verified', 'disabled', 'deleted'].includes(record.status)) return;
  const source = { message: message._id, conversation, listing, at: message.createdAt,
    statement: finding.evidence, buyerQuestion: finding.buyerQuestion, buyerMessage: finding.buyerMessage };
  if (finding.listingScoped) {
    const newest = record.sources[0];
    if (!verified && newest && (newest.at > source.at ||
      (newest.at.getTime() === source.at.getTime() && String(newest.message) >= String(source.message)))) return;
    if (finding.retract && !newest) return;
    const age = memoryLifetime(finding.kind);
    const same = record.value?.toLowerCase() === finding.value.toLowerCase();
    if (record.value && (!same || finding.retract)) {
      record.history.push({ value: record.value, referenceAt: record.referenceAt, message: newest?.message, supersededAt: source.at });
    }
    record.set({
      kind: finding.kind,
      value: finding.retract ? undefined : finding.value,
      sources: addSource(same ? record.sources : [], source, 5),
      status: verified ? 'verified' : finding.retract ? 'outdated' : 'active',
      confidence: verified ? 'seller_verified' : 'explicit',
      validUntil: !verified && age ? new Date(source.at.getTime() + age) : undefined,
      referenceAt: same ? record.referenceAt ?? finding.referenceAt : finding.referenceAt,
    });
  } else {
    const evidence = addSource(
      record.evidence.filter(({ at }) => Date.now() - at.getTime() < windowMs),
      { ...source, value: finding.value }, 12,
    );
    const key = evidenceKey(finding.kind, finding.value);
    const matching = evidence.filter(({ value }) => evidenceKey(finding.kind, value) === key);
    const distinct = (key) => new Set(matching.map((item) => String(item[key]))).size;
    const recurring = !finding.retract && distinct('message') >= 3 && distinct('conversation') >= 2;
    record.evidence = evidence;
    record.kind = finding.kind;
    if (recurring) {
      const age = memoryLifetime(finding.kind);
      record.set({
        value: finding.value, status: 'active', confidence: 'recurring', sources: matching.slice(0, 5),
        validUntil: age ? new Date(source.at.getTime() + age) : undefined,
      });
    } else if (finding.retract && record.status === 'active') {
      record.set({ status: 'outdated', value: undefined, sources: [source], confidence: 'explicit' });
    } else if (!record.status || record.status === 'learning') {
      record.set({ status: 'learning', value: finding.value, confidence: 'insufficient', sources: [source] });
    }
  }
  await record.save({ session });
}

export function relevantLearnedMemory(seller, listingId) {
  return LearnedMemory.find({
    seller, listing: { $in: [null, listingId] }, status: { $in: ['active', 'verified'] },
    $or: [{ validUntil: null }, { validUntil: { $gt: new Date() } }],
  }).sort({ updatedAt: -1, _id: 1 }).lean();
}
