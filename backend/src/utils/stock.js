import { Item } from '../models/Item.js';
import { Stock } from '../models/Stock.js';
import { StockMovement } from '../models/StockMovement.js';
import { Warehouse } from '../models/Warehouse.js';
import { bringBack } from './deleted.js';
import { badRequest } from './errors.js';
import { roundQuantity } from './values.js';

/**
 * The only way stock changes. Adds `delta` (negative to remove), refuses to go below
 * zero even when two people sell the last unit at once, and records the movement.
 *
 * `movement` says why: { reason, reference, note, by }. Always call inside a transaction.
 */
export async function changeStock({
  organization,
  warehouse,
  item,
  itemName,
  delta: change,
  session,
  movement,
  shortageMessage,
}) {
  const delta = roundQuantity(change);
  if (!delta) return null;
  const key = { organization, warehouse, item };

  const stock =
    delta > 0
      ? await Stock.findOneAndUpdate(key, { $inc: { quantity: delta } }, { new: true, upsert: true, session })
      : await Stock.findOneAndUpdate(
          { ...key, quantity: { $gte: -delta } },
          { $inc: { quantity: delta } },
          { new: true, session }
        );

  if (!stock) {
    const current = await Stock.findOne(key).session(session);
    const available = current?.quantity || 0;
    throw badRequest(
      shortageMessage?.(available) || `Not enough stock for ${itemName || 'this item'}. Available: ${available}`
    );
  }

  // 0.3 - 0.1 leaves 0.19999999999999998, which would refuse a later sale of 0.2.
  if (stock.quantity !== roundQuantity(stock.quantity)) {
    stock.quantity = roundQuantity(stock.quantity);
    await stock.save({ session });
  }

  // Cancelling an old sale can return stock of something deleted. Stock is never hidden.
  if (delta > 0) {
    await bringBack(Item, item, session);
    await bringBack(Warehouse, warehouse, session);
  }

  await StockMovement.create([{ ...key, delta, balance: stock.quantity, ...movement }], { session });
  return stock;
}
