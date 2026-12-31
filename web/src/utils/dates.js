const pad = (number) => String(number).padStart(2, '0');

function toDate(value) {
  const date = new Date(value);
  return !value || Number.isNaN(date.getTime()) ? null : date;
}

/** Date object or ISO string to the local value of a date input. */
export function toDateInput(value) {
  const date = toDate(value);
  return date ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : '';
}

/** Date object or ISO string to the local value of a datetime-local input. */
export function toDateTimeInput(value) {
  const date = toDate(value);
  return date ? `${toDateInput(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}` : '';
}

/** Local value of a datetime-local input to an exact time for the API. */
export const fromDateTimeInput = (value) => (value ? new Date(value).toISOString() : undefined);

/** 25 Dec, or 25 Dec 2025 when it is not this year. */
export function formatDate(value) {
  const date = toDate(value);
  if (!date) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(!sameYear && { year: 'numeric' }) });
}

/** 25 Dec 2026, for papers that are kept. */
export const formatFullDate = (value) =>
  toDate(value)?.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) || '';

export function formatTime(value) {
  const date = toDate(value);
  return date ? date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase() : '';
}

export const formatDateTime = (value) => (toDate(value) ? `${formatDate(value)}, ${formatTime(value)}` : '');

const daysAgo = (days) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
};

/** Heading for a day in a list. */
export function dayLabel(value) {
  const day = toDateInput(value);
  if (day === toDateInput(new Date())) return 'Today';
  if (day === toDateInput(daysAgo(1))) return 'Yesterday';
  return `${toDate(value).toLocaleDateString('en-GB', { weekday: 'short' })} ${formatDate(value)}`;
}

/** Date range of a report period, as plain dates that include both days. */
export function periodRange(period) {
  const today = new Date();
  const to = toDateInput(today);
  if (period === 'today') return { from: to, to };
  if (period === 'week') return { from: toDateInput(daysAgo(6)), to };
  if (period === 'month') return { from: toDateInput(new Date(today.getFullYear(), today.getMonth(), 1)), to };
  if (period === 'year') return { from: toDateInput(new Date(today.getFullYear(), today.getMonth() - 11, 1)), to };
  return { from: '', to: '' };
}

/** A plain date such as 2026-12-25 at the start of that day here. A month or a year gives its first day. */
const dayStart = (day) => new Date(`${day}${'-01-01'.slice(day.length - 4)}T00:00`);

/** The same day in an earlier month, or the last day of a shorter one. */
function monthsBefore(date, months) {
  const lastDay = new Date(date.getFullYear(), date.getMonth() - months + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() - months, Math.min(date.getDate(), lastDay));
}

/** What to compare a period with: the same days of last month or last year, or as many days before it. */
export function previousRange(period, { from, to }) {
  if (!from || !to || from > to) return null;
  const [start, end] = [dayStart(from), dayStart(to)];
  const months = { month: 1, year: 12 }[period];
  if (months) return { from: toDateInput(monthsBefore(start, months)), to: toDateInput(monthsBefore(end, months)) };
  const days = Math.round((end - start) / 86400000) + 1;
  const earlier = (date) => toDateInput(new Date(date.getFullYear(), date.getMonth(), date.getDate() - days));
  return { from: earlier(start), to: earlier(end) };
}

/** 1 – 30 Nov, 28 Nov – 4 Dec, 25 Dec or yesterday. */
export function formatRange({ from, to }) {
  if (from === to) return from === toDateInput(daysAgo(1)) ? 'yesterday' : formatDate(dayStart(from));
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${sameMonth ? dayStart(from).getDate() : formatDate(dayStart(from))} – ${formatDate(dayStart(to))}`;
}

/**
 * The name of a day (2026-12-25), month (2026-12) or year (2026) in a chart. `count` is how many
 * the axis shows: months of more than one year need the year too. Without it, the name is written out.
 */
export function chartDate(date, unit, count) {
  if (unit === 'year') return date;
  const start = dayStart(date);
  if (unit === 'month') {
    if (!count) return start.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    return start.toLocaleDateString('en-GB', { month: 'short', ...(count > 12 && { year: '2-digit' }) });
  }
  if (count) return start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `${start.toLocaleDateString('en-GB', { weekday: 'short' })} ${formatDate(start)}`;
}
