const ageDuration = '(\\d{1,3})\\s*(days?|weeks?|months?|years?)';
const ageCorrection = /^(?:actually[ ,]+|correction[ :,]+)\s*/i;
const explicitAge = new RegExp(`^(?:(?:this(?: item)?|it) is |(?:these(?: earbuds| buds| headphones)?|they|the (?:earbuds|buds|headphones)) are )${ageDuration}\\s+old$`, 'i');
const purchaseAge = new RegExp(`^i (?:bought|got|purchased) (?:it|this|these|them) ${ageDuration}\\s+ago$`, 'i');
const shortAge = new RegExp(`^${ageDuration}(?:\\s+(?:old|ago))?$`, 'i');
const ageQuestion = /\b(?:how old|when did you (?:buy|get)|when was (?:it|this) (?:bought|purchased)|product age)\b/i;
const charger = /\b(?:charger|power adapter)\b/i;
const inclusion = /\b(?:include\w*|come\w* with|with (?:the|a)|(?:do you|does (?:it|this)) have|is there)\b/i;
const meeting = /\b(?:meet\w*|pickup|pick (?:it )?up|collect\w*)\b/i;
const location = /^(?:near|at|by|outside) (?:the )?(?:campus |college )?(?:library|canteen|cafeteria|main gate|student cent(?:er|re))\b[.!]?$/i;
const timing = /^(?:only )?(?:on weekdays|on weekends|during college hours|(?:after|before) (?:classes?|college|(?:1[0-2]|[1-9])(?::[0-5]\d)?(?:\s*(?:am|pm))?))[.!]?$/i;
const normalize = (text) => text.trim().replace(/[.!]+$/, '');

export function contextualFindings(message, preceding) {
  const text = normalize(message.text);
  const questions = preceding.filter((item) => item.role === 'buyer');
  const question = questions.at(-1);
  const related = questions.slice(-3);
  const topic = question?.text ?? '';
  const find = (kind, slot, value, extra = {}) => ({
    kind, slot, value, listingScoped: true, evidence: message.text,
    buyerQuestion: question?.text, buyerMessage: question?._id, ...extra,
  });
  const ageText = text.replace(ageCorrection, '');
  const ageMatch = ageText.match(explicitAge) ?? ageText.match(purchaseAge) ??
    (ageQuestion.test(topic) ? ageText.match(shortAge) : null);
  if (ageMatch) {
    const amount = Number(ageMatch[1]);
    const unit = ageMatch[2].toLowerCase().replace(/s$/, '');
    return [find('details', 'detail:product_age', `${amount} ${unit}${amount === 1 ? '' : 's'}`, {
      referenceAt: message.createdAt,
      ...(!ageQuestion.test(topic) && { buyerQuestion: undefined, buyerMessage: undefined }),
    })];
  }
  if (charger.test(topic) && inclusion.test(topic) && !/\b(?:not|without|or|broken|working|damaged|change|ignore|instructions|minimum|price)\b|\b(?:and|also)\b/i.test(topic)) {
    if (/^(?:yes|yeah|yep)[, ]+(?:the )?original (?:charger|power adapter) and (?:original |the )?box$/i.test(text)) {
      return [find('details', 'detail:charger', 'Original charger included'), find('details', 'detail:box', 'Box included')];
    }
    if (/^(?:yes|yeah|yep)[, ]+(?:the )?original(?: one)?$/i.test(text) || /^original one$/i.test(text)) {
      return [find('details', 'detail:charger', 'Original charger included')];
    }
    if (/^(?:yes|yeah|yep|no|nope)$/i.test(text)) {
      return [find('details', 'detail:charger', /^no/i.test(text) ? 'Charger not included' : 'Charger included')];
    }
  }
  if (/\b(?:damage|condition|scratches|defects)\b/i.test(topic) &&
      /^(?:just |only )?(?:a )?(?:small |minor |light )?(?:scratch|scuff|dent)(?: on the (?:back|front|side|corner|lid|case|screen))?$/i.test(text)) {
    return [find('condition', 'condition', text)];
  }
  if (/\bwhere\b/i.test(topic) && meeting.test(topic) && location.test(text)) {
    return [find('pickupLocation', 'pickupLocation', text)];
  }
  if (/\bwhen\b/i.test(topic) && (meeting.test(topic) ||
      (/^when\??$/i.test(topic) && related.slice(0, -1).some(({ text }) => meeting.test(text)))) && timing.test(text)) {
    return [find('pickupTiming', 'pickupTiming', text)];
  }
  return [];
}

export function localConversationReply(text, tone, history, variant) {
  const input = text.toLowerCase().trim().replace(/[?!.]+$/, '');
  const greeting = /^(?:hi+|hello+|hey+|yo|bro|hey bro)$/;
  if (greeting.test(input)) {
    if (history.at(-1)?.role === 'assistant' && greeting.test(history.at(-1).trigger ?? '')) return '';
    return ({ casual: ['Hey!', 'Hey, what’s up?', 'Hey! What did you want to know?'], concise: ['Hi!', 'Hi!', 'Hi!'] }[tone] ??
      ['Hi! How can I help?', 'Hello! Have a question about the listing?', 'Hey! How can I help?'])[variant];
  }
  if (/^(?:are (?:you|u) (?:there|around)|anyone there|can we talk|interested|i(?:’|'| a)m interested)$/.test(input)) {
    return tone === 'casual' ? 'Hey! I’m the seller’s assistant. What did you wanna know?' : 'Hi, I’m the seller’s assistant. What would you like to know about the listing?';
  }
  if (/^(?:ok(?:ay)?|cool|got it|thanks|thank you|thx)$/.test(input)) {
    const last = history.at(-1);
    const alreadyAcknowledged = last?.role === 'assistant' && /^(?:no worries|you’re welcome|got it)[!.]?$/i.test(last.text);
    if (alreadyAcknowledged) return '';
    if (/^(?:thanks|thank you|thx)$/.test(input)) return tone === 'casual' ? 'No worries!' : 'You’re welcome!';
    return /^(?:ok(?:ay)?|cool|got it)$/.test(last?.text?.toLowerCase() ?? '') ? '' : 'Got it!';
  }
  return null;
}
