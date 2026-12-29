import { Item } from '../models/Item.js';
import { assertNotDeleted } from './deleted.js';
import { badRequest, notFound } from './errors.js';
import { money, nonNegativeNumber, roundQuantity } from './values.js';

/**
 * Prices the requested lines of a sale or quotation. `previousLines` are the lines already
 * saved: they keep the cost they were sold at, so editing an old sale never rewrites its profit.
 * The discount comes off the total, and so off the profit too.
 */
export async function buildLines({ organization, items, previousLines = [], discount = 0, session }) {
  if (!Array.isArray(items) || items.length === 0) throw badRequest('Add at least one item');

  const previous = new Map(previousLines.map((line) => [String(line.item), line]));
  const names = new Map();
  const lines = [];

  for (const line of items) {
    const quantity = roundQuantity(line.quantity);
    if (!line.itemId || !(quantity > 0)) throw badRequest('Each line needs an item and a quantity above 0');

    const item = await Item.findOne({ _id: line.itemId, organization }).session(session);
    if (!item) throw notFound('One of the items was not found');
    names.set(String(item._id), item.name);

    const before = previous.get(String(item._id));
    // An old sale can still be edited after one of its items was deleted.
    if (!before) assertNotDeleted(item);
    const unitManufacturingPrice = nonNegativeNumber(
      line.unitManufacturingPrice ?? before?.unitManufacturingPrice ?? item.manufacturingPrice,
      'Cost price'
    );
    const unitSellingPrice = nonNegativeNumber(
      line.unitSellingPrice ?? before?.unitSellingPrice ?? item.sellingPrice,
      'Selling price'
    );
    const lineManufacturingTotal = money(unitManufacturingPrice * quantity);
    const lineSellingTotal = money(unitSellingPrice * quantity);

    lines.push({
      item: item._id,
      quantity,
      unitManufacturingPrice,
      unitSellingPrice,
      lineManufacturingTotal,
      lineSellingTotal,
      lineProfit: money(lineSellingTotal - lineManufacturingTotal),
    });
  }

  const manufacturingTotal = money(lines.reduce((sum, line) => sum + line.lineManufacturingTotal, 0));
  const beforeDiscount = money(lines.reduce((sum, line) => sum + line.lineSellingTotal, 0));
  const taken = money(nonNegativeNumber(discount || 0, 'Discount'));
  if (taken > beforeDiscount) throw badRequest('The discount cannot be more than the bill');
  const sellingTotal = money(beforeDiscount - taken);
  return { lines, names, discount: taken, manufacturingTotal, sellingTotal, profit: money(sellingTotal - manufacturingTotal) };
}
