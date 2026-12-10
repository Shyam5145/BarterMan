const dayMs = 86400000;

export function campusCalendarDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function elapsedProductAge(from, to = campusCalendarDate()) {
  if (!from || from > to) return '';
  const days = Math.round((Date.parse(to) - Date.parse(from)) / dayMs);
  if (!Number.isFinite(days)) return '';
  if (!days) return 'less than a day';
  const months = elapsedMonths(from, to);
  if (months >= 12) {
    const years = Math.floor(months / 12);
    const rest = months % 12;
    return `${years} year${years === 1 ? '' : 's'}${rest ? ` and ${rest} month${rest === 1 ? '' : 's'}` : ''}`;
  }
  if (months > 0) return `${months} month${months === 1 ? '' : 's'}`;
  return `${days} day${days === 1 ? '' : 's'}`;
}

function elapsedMonths(from, to) {
  const [year, month, day] = from.split('-').map(Number);
  const [endYear, endMonth, endDay] = to.split('-').map(Number);
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  return (endYear - year) * 12 + endMonth - month - Number(endDay < Math.min(day, lastDay));
}

export function approximateProductAge(value, reference, today = campusCalendarDate()) {
  const match = value?.trim().match(/^(?:about |around |roughly |approximately )?(\d{1,3})\s*(days?|weeks?|months?|years?)(?:\s+old)?[.!]?$/i);
  if (!match || !reference || reference > today) return '';
  const elapsed = (Date.parse(today) - Date.parse(reference)) / dayMs;
  if (!Number.isFinite(elapsed)) return '';
  const unit = match[2].toLowerCase().replace(/s$/, '');
  const increase = unit === 'month' ? elapsedMonths(reference, today) :
    unit === 'year' ? Math.floor(elapsedMonths(reference, today) / 12) : Math.floor(elapsed / (unit === 'week' ? 7 : 1));
  const amount = Number(match[1]) + increase;
  if (!amount) return 'less than a day old';
  return `About ${amount} ${unit}${amount === 1 ? '' : 's'} old`;
}
