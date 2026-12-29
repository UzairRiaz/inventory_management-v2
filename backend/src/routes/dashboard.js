import { Router } from 'express';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { Item } from '../models/Item.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { Purchase } from '../models/Purchase.js';
import { Sale } from '../models/Sale.js';
import { Stock } from '../models/Stock.js';
import { StockRequest } from '../models/StockRequest.js';
import { SupplierEntry } from '../models/SupplierEntry.js';
import { NOT_DELETED } from '../utils/deleted.js';
import { customerBalances } from '../utils/dues.js';
import { businessToday, dateRange, money } from '../utils/values.js';
import { ACTIVE } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);

async function lowStock(req) {
  const items = await Item.find(withTenantFilter(req, { reorderLevel: { $ne: null }, ...NOT_DELETED }))
    .select('name reorderLevel')
    .lean();
  if (items.length === 0) return [];

  const totals = await Stock.aggregate([
    { $match: withTenantFilter(req, { item: { $in: items.map((item) => item._id) } }) },
    { $group: { _id: '$item', quantity: { $sum: '$quantity' } } },
  ]);
  const quantityOf = new Map(totals.map((row) => [String(row._id), row.quantity]));

  return items
    .map((item) => ({ ...item, quantity: quantityOf.get(String(item._id)) || 0 }))
    .filter((item) => item.quantity <= item.reorderLevel)
    .sort((a, b) => a.quantity - b.quantity);
}

/** First group of an aggregation, with zero for anything missing. */
const sumOf = async (Model, match, field) => {
  const [row] = await Model.aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${field}` }, count: { $sum: 1 } } },
  ]);
  return { total: money(row?.total), count: row?.count || 0 };
};

// GET /api/dashboard — everything the home screen shows, in one request
router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const isStaff = req.auth.role === 'staff';
    const today = businessToday();
    const range = dateRange({ from: today, to: today });

    const [balances, sales, cashIn, toPay, supplierEntries, low, pendingRequests, recentSales] = await Promise.all([
      customerBalances(req.tenant.organizationId),
      sumOf(Sale, withTenantFilter(req, { soldAt: range, ...ACTIVE }), 'sellingTotal'),
      sumOf(LedgerEntry, withTenantFilter(req, { entryDate: range, type: 'credit', source: 'auto', ...ACTIVE }), 'amount'),
      isStaff
        ? null
        : sumOf(
            Purchase,
            withTenantFilter(req, { paymentType: 'credit', remainingAmount: { $gt: 0 }, ...ACTIVE }),
            'remainingAmount'
          ),
      isStaff ? null : sumOf(SupplierEntry, withTenantFilter(req, { remainingAmount: { $gt: 0 }, ...ACTIVE }), 'remainingAmount'),
      lowStock(req),
      StockRequest.countDocuments(
        withTenantFilter(req, { status: 'pending', ...(isStaff && { requestedBy: req.auth.sub }) })
      ),
      Sale.find(withTenantFilter(req, ACTIVE))
        .select('customerName sellingTotal remainingAmount paymentType soldAt')
        .sort({ soldAt: -1, _id: -1 })
        .limit(5)
        .lean(),
    ]);

    const owing = balances.filter((row) => row.total > 0);
    res.json({
      toReceive: { total: money(owing.reduce((sum, row) => sum + row.total, 0)), customers: owing.length },
      ...(toPay && { toPay: { total: money(toPay.total + supplierEntries.total), purchases: toPay.count } }),
      today: { sales: sales.total, salesCount: sales.count, cashIn: cashIn.total },
      lowStock: low,
      pendingRequests,
      recentSales,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
