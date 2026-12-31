import { withTenantFilter } from '../middleware/tenant.js';
import { Item } from '../models/Item.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { Purchase } from '../models/Purchase.js';
import { Sale } from '../models/Sale.js';
import { Stock } from '../models/Stock.js';
import { SupplierEntry } from '../models/SupplierEntry.js';
import { customerBalances } from './dues.js';
import { findAutomaticEntries } from './ledger.js';
import { exactText } from './paging.js';
import { businessDay, businessOffset, money } from './values.js';
import { ACTIVE } from './void.js';

// ── How the shop stands now ───────────────────────────────

/** Total of one field, and how many records it came from. */
export async function sumOf(Model, match, field) {
  const [row] = await Model.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${field}` }, count: { $sum: 1 } } },
  ]);
  return { total: money(row?.total), count: row?.count || 0 };
}

export async function toReceive(req) {
  const owing = (await customerBalances(req.tenant.organizationId)).filter((row) => row.total > 0);
  return { total: money(owing.reduce((sum, row) => sum + row.total, 0)), customers: owing.length };
}

export async function toPay(req) {
  const unpaid = withTenantFilter(req, { remainingAmount: { $gt: 0 }, ...ACTIVE });
  const [purchases, entries] = await Promise.all([
    sumOf(Purchase, { ...unpaid, paymentType: 'credit' }, 'remainingAmount'),
    sumOf(SupplierEntry, unpaid, 'remainingAmount'),
  ]);
  return { total: money(purchases.total + entries.total), purchases: purchases.count };
}

/** Stock at the latest cost price. Items without one count as 0, so they are counted too. */
export async function stockValue(req) {
  const [row] = await Stock.aggregate([
    { $match: withTenantFilter(req, { quantity: { $gt: 0 } }) },
    { $group: { _id: '$item', quantity: { $sum: '$quantity' } } },
    { $lookup: { from: Item.collection.name, localField: '_id', foreignField: '_id', as: 'item' } },
    { $project: { quantity: 1, cost: { $ifNull: [{ $first: '$item.manufacturingPrice' }, 0] } } },
    {
      $group: {
        _id: null,
        value: { $sum: { $multiply: ['$quantity', '$cost'] } },
        withoutCost: { $sum: { $cond: [{ $gt: ['$cost', 0] }, 0, 1] } },
      },
    },
  ]);
  return { value: money(row?.value), withoutCost: row?.withoutCost || 0 };
}

// ── Sales and expenses of a period ────────────────────────

/** Sales, cost and profit. `soldAt` is a Mongo date range, or null for all time. */
export async function salesSummary(req, soldAt) {
  // Deleted services too: they still count in the sales they were part of.
  const services = await Item.find(withTenantFilter(req, { itemType: 'service' })).distinct('_id');
  const serviceLines = { $filter: { input: '$items', cond: { $in: ['$$this.item', services] } } };

  const [summary] = await Sale.aggregate([
    { $match: withTenantFilter(req, { ...ACTIVE, ...(soldAt && { soldAt }) }) },
    {
      $group: {
        _id: null,
        // Before the discount, which is taken off the whole bill and not off a line.
        servicesTotal: { $sum: { $sum: { $map: { input: serviceLines, in: '$$this.lineSellingTotal' } } } },
        discountTotal: { $sum: '$discount' },
        manufacturingTotal: { $sum: '$manufacturingTotal' },
        sellingTotal: { $sum: '$sellingTotal' },
        profit: { $sum: '$profit' },
        totalSales: { $sum: 1 },
      },
    },
  ]);
  return (
    summary || { servicesTotal: 0, discountTotal: 0, manufacturingTotal: 0, sellingTotal: 0, profit: 0, totalSales: 0 }
  );
}

/**
 * Money out that someone typed into the cash book. What the app adds itself, such as purchases,
 * is not an expense, because goods already count as cost when they are sold. The same goes for
 * old typed entries that name an item.
 */
const TYPED_MONEY_OUT = { type: 'debit', source: { $nin: ['auto', 'backfill'] }, item: null };

/** The owner's own money is not a cost of running the shop, so it does not lower the profit. */
const OWNER_TOOK = 'owner took money';

/** Finds the cash book entries behind one kind of expense. `none` finds those without a kind. */
export const expenseFilter = (kind) => ({
  ...TYPED_MONEY_OUT,
  category: kind === 'none' ? { $in: [null, ''] } : exactText(kind),
});

/** Expenses by kind, biggest first, and what the owner took. A null kind means none was chosen. */
export async function expenseSummary(req, entryDate) {
  const typed = await LedgerEntry.find(withTenantFilter(req, { ...TYPED_MONEY_OUT, ...ACTIVE, ...(entryDate && { entryDate }) }))
    .select('amount category source')
    .sort({ entryDate: -1 })
    .lean();
  const automatic = await findAutomaticEntries(req.tenant.organizationId, typed.filter((entry) => !entry.source));

  const kinds = new Map();
  let ownerTook = 0;
  for (const { _id, amount, category } of typed) {
    const key = (category || '').toLowerCase();
    if (automatic.has(String(_id))) continue;
    if (key === OWNER_TOOK) {
      ownerTook = money(ownerTook + amount);
    } else {
      const row = kinds.get(key) || { kind: category || null, total: 0 };
      row.total = money(row.total + amount);
      kinds.set(key, row);
    }
  }
  const rows = [...kinds.values()].sort((a, b) => b.total - a.total);
  return { ownerTook, expenses: { total: money(rows.reduce((sum, row) => sum + row.total, 0)), kinds: rows } };
}

// ── Charts ────────────────────────────────────────────────

const MAX_DAYS = 31;
const MAX_MONTHS = 36;
/** How much of YYYY-MM-DD names a day, a month and a year. */
const KEY_LENGTH = { day: 10, month: 7, year: 4 };

const asDate = (day) => new Date(`${day}T00:00:00.000Z`);
const daysIn = (from, to) => (asDate(to) - asDate(from)) / 86400000 + 1;
const monthsIn = (from, to) => (to.slice(0, 4) - from.slice(0, 4)) * 12 + (to.slice(5, 7) - from.slice(5, 7)) + 1;

/** The days a chart covers. Very long periods start and end where the records do. */
function chartSpan({ $gte, $lte } = {}, first, last) {
  const today = businessDay();
  const lastKnown = last > today ? last : today;
  const from = $gte ? businessDay($gte) : first || lastKnown;
  const to = $lte ? businessDay($lte) : lastKnown;
  if (monthsIn(from, to) <= MAX_MONTHS) return [from, to];
  const end = to < lastKnown ? to : lastKnown;
  const start = first || end;
  return [from > start ? from : start, end];
}

function keysBetween(from, to, unit) {
  const length = KEY_LENGTH[unit];
  // From the first day of the month or year, because adding a month to the 31st skips one.
  const date = asDate(`${from.slice(0, length)}${'-01-01'.slice(length - 4)}`);
  const keys = [];
  for (let key = from.slice(0, length); key <= to.slice(0, length); key = date.toISOString().slice(0, length)) {
    keys.push(key);
    if (unit === 'day') date.setUTCDate(date.getUTCDate() + 1);
    else if (unit === 'month') date.setUTCMonth(date.getUTCMonth() + 1);
    else date.setUTCFullYear(date.getUTCFullYear() + 1);
  }
  return keys;
}

const byDay = (Model, match, field, sums) =>
  Model.aggregate([
    { $match: match },
    { $group: { _id: { $dateToString: { date: `$${field}`, format: '%Y-%m-%d', timezone: businessOffset() } }, ...sums } },
  ]);

/** Sales, profit and money in and out for each day, month or year, those with nothing included. */
export async function chartRows(req, range) {
  const amountOf = (type) => ({ $sum: { $cond: [{ $eq: ['$type', type] }, '$amount', 0] } });
  const [sales, cash] = await Promise.all([
    byDay(Sale, withTenantFilter(req, { ...ACTIVE, ...(range && { soldAt: range }) }), 'soldAt', {
      sales: { $sum: '$sellingTotal' },
      profit: { $sum: '$profit' },
    }),
    byDay(LedgerEntry, withTenantFilter(req, { ...ACTIVE, ...(range && { entryDate: range }) }), 'entryDate', {
      in: amountOf('credit'),
      out: amountOf('debit'),
    }),
  ]);

  const known = [...sales, ...cash].map((row) => row._id).sort();
  const [from, to] = chartSpan(range || {}, known[0], known[known.length - 1]);
  const unit = daysIn(from, to) <= MAX_DAYS ? 'day' : monthsIn(from, to) <= MAX_MONTHS ? 'month' : 'year';

  const rows = new Map(keysBetween(from, to, unit).map((date) => [date, { date, sales: 0, profit: 0, in: 0, out: 0 }]));
  for (const { _id, ...sums } of [...sales, ...cash]) {
    const row = rows.get(_id.slice(0, KEY_LENGTH[unit]));
    for (const [name, value] of Object.entries(sums)) row[name] = money(row[name] + value);
  }
  return { unit, rows: [...rows.values()] };
}
