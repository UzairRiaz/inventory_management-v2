import { withTenantFilter } from '../middleware/tenant.js';
import { CashClosing } from '../models/CashClosing.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { money } from './values.js';
import { ACTIVE } from './void.js';

const sumWhere = (type) => ({ $sum: { $cond: [{ $eq: ['$type', type] }, '$amount', 0] } });

/** What the drawer should hold at `now`: what the last count left, plus cash in, minus cash out. */
export async function loadDrawer(req, now) {
  const last = await CashClosing.findOne(withTenantFilter(req)).sort({ countedAt: -1 }).lean();
  if (!last) return { last: null, cashIn: 0, cashOut: 0, people: [], cancelled: 0 };

  const cash = withTenantFilter(req, { method: 'cash' });
  const [people, [cancelled]] = await Promise.all([
    LedgerEntry.aggregate([
      { $match: { ...cash, ...ACTIVE, entryDate: { $gt: last.countedAt, $lte: now } } },
      { $group: { _id: '$createdBy', cashIn: sumWhere('credit'), cashOut: sumWhere('debit') } },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      { $project: { _id: 0, name: { $ifNull: [{ $first: '$user.name' }, 'Unknown'] }, cashIn: 1, cashOut: 1 } },
      { $sort: { cashIn: -1, name: 1 } },
    ]),
    // Counted last time and cancelled since. The money may or may not have been handed back.
    LedgerEntry.aggregate([
      { $match: { ...cash, status: 'void', voidedAt: { $gt: last.countedAt }, entryDate: { $lte: last.countedAt } } },
      { $group: { _id: null, cashIn: sumWhere('credit'), cashOut: sumWhere('debit') } },
    ]),
  ]);

  const cashIn = money(people.reduce((sum, row) => sum + row.cashIn, 0));
  const cashOut = money(people.reduce((sum, row) => sum + row.cashOut, 0));
  return {
    last,
    cashIn,
    cashOut,
    expected: money(last.left + cashIn - cashOut),
    people,
    cancelled: money((cancelled?.cashIn || 0) - (cancelled?.cashOut || 0)),
  };
}
