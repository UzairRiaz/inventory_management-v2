import { Stock } from '../models/Stock.js';
import { badRequest } from './errors.js';

/**
 * The only way stock changes. Adds `delta` (negative to remove) and refuses to
 * go below zero, even when two people sell the last unit at the same time.
 */
export async function changeStock({ organization, warehouse, item, itemName, delta, session, shortageMessage }) {
  if (!delta) return null;
  const key = { organization, warehouse, item };

  if (delta > 0) {
    return Stock.findOneAndUpdate(key, { $inc: { quantity: delta } }, { new: true, upsert: true, session });
  }

  const updated = await Stock.findOneAndUpdate(
    { ...key, quantity: { $gte: -delta } },
    { $inc: { quantity: delta } },
    { new: true, session }
  );
  if (updated) return updated;

  const current = await Stock.findOne(key).session(session ?? null);
  const available = current?.quantity || 0;
  throw badRequest(
    shortageMessage?.(available) || `Not enough stock for ${itemName || 'this item'}. Available: ${available}`
  );
}
