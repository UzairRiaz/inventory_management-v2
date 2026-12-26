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
  return { from: '', to: '' };
}
