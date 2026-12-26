const numbers = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const amounts = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** For quantities, which can have up to 3 decimals. */
export const formatNumber = (value) => numbers.format(Number(value || 0));

export function formatMoney(value) {
  const amount = Number(value || 0);
  return `${amount < 0 ? '−' : ''}Rs ${amounts.format(Math.abs(amount))}`;
}

/** A customer's balance in words. Below zero, it is money they paid in advance. */
export const formatBalance = (balance) => (balance < 0 ? `Advance ${formatMoney(-balance)}` : `Balance ${formatMoney(balance)}`);

const METHOD_NAMES = { cash: 'Cash', bank: 'Bank', wallet: 'Easypaisa / JazzCash', none: 'Not recorded' };
export const METHODS = ['cash', 'bank', 'wallet'].map((value) => ({ value, label: METHOD_NAMES[value] }));
export const methodName = (method) => METHOD_NAMES[method];
/** For lists, where cash is the usual case and needs no words. */
export const unusualMethod = (method) => (method && method !== 'cash' ? METHOD_NAMES[method] : '');

/** Rounds to 2 decimals, the same way the API does. */
export const money = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

/** Rounds to 3 decimals, the same way the API does. */
export const roundQuantity = (value) => Math.round(Number(value || 0) * 1000) / 1000;

/** A short number for a sale, made from its id so that old sales have one too. */
export const billNumber = (sale) => sale._id.slice(-6).toUpperCase();

export const plural = (count, word, words = `${word}s`) => `${formatNumber(count)} ${count === 1 ? word : words}`;

export const capitalize = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');

export const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** True when every word of the search appears somewhere in the given texts. */
export function matches(search, ...texts) {
  const haystack = texts.filter(Boolean).join(' ').toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
}

/** Local numbers such as 0300 1234567 need the country code for WhatsApp. */
function whatsAppNumber(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) return `92${digits.slice(1)}`;
  return digits;
}

export function whatsAppLink(phone, text) {
  return `https://wa.me/${whatsAppNumber(phone)}?text=${encodeURIComponent(text)}`;
}
