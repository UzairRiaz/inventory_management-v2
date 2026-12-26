import { badRequest } from './errors.js';

/** How money changed hands. "wallet" is Easypaisa or JazzCash. Older records have none. */
export const METHODS = ['cash', 'bank', 'wallet'];
export const methodField = { type: String, enum: METHODS };

/** The way of payment of this request. Older versions of the app do not send one. */
export function readMethod(req) {
  const method = req.body?.method || 'cash';
  if (!METHODS.includes(method)) throw badRequest('Choose cash, bank or Easypaisa/JazzCash');
  return method;
}
