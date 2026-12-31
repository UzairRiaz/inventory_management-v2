import { badRequest } from './errors.js';

/** Rounds money to 2 decimals so 0.1 + 0.2 style errors never reach a balance. */
export const money = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

/** Rounds a quantity to 3 decimals, enough for grams and millimetres. */
export const roundQuantity = (value) => Math.round(Number(value || 0) * 1000) / 1000;

export function positiveNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw badRequest(`${label} must be greater than 0`);
  return number;
}

export function nonNegativeNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw badRequest(`${label} cannot be negative`);
  return number;
}

export function dateOr(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw badRequest('Invalid date');
  return date;
}

/** The time zone all shops work in, as +05:00. */
export const businessOffset = () => process.env.BUSINESS_UTC_OFFSET || '+05:00';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Builds a Mongo range from ?from= and ?to=. Plain dates cover the whole day in
 * the business time zone, so sales made on the "to" date are included.
 */
export function dateRange({ from, to } = {}) {
  const offset = businessOffset();
  const range = {};
  if (from) range.$gte = dateOr(DATE_ONLY.test(from) ? `${from}T00:00:00.000${offset}` : from);
  if (to) range.$lte = dateOr(DATE_ONLY.test(to) ? `${to}T23:59:59.999${offset}` : to);
  return Object.keys(range).length > 0 ? range : null;
}

/** The date (YYYY-MM-DD) in the business time zone, today if no time is given. */
export function businessDay(time = new Date()) {
  const [, sign, hours, minutes] = /^([+-])(\d{2}):(\d{2})$/.exec(businessOffset());
  const offset = (Number(hours) * 60 + Number(minutes)) * (sign === '-' ? -1 : 1);
  return new Date(time.getTime() + offset * 60000).toISOString().slice(0, 10);
}
