import { Router } from 'express';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { Item } from '../models/Item.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { Sale } from '../models/Sale.js';
import { Stock } from '../models/Stock.js';
import { StockRequest } from '../models/StockRequest.js';
import { sumOf, toPay, toReceive } from '../utils/accounts.js';
import { NOT_DELETED } from '../utils/deleted.js';
import { businessDay, dateRange } from '../utils/values.js';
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

// GET /api/dashboard — everything the home screen shows, in one request
router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const isStaff = req.auth.role === 'staff';
    const today = businessDay();
    const range = dateRange({ from: today, to: today });

    const [receive, sales, cashIn, pay, low, pendingRequests, recentSales] = await Promise.all([
      toReceive(req),
      sumOf(Sale, withTenantFilter(req, { soldAt: range, ...ACTIVE }), 'sellingTotal'),
      sumOf(LedgerEntry, withTenantFilter(req, { entryDate: range, type: 'credit', source: 'auto', ...ACTIVE }), 'amount'),
      isStaff ? null : toPay(req),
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

    res.json({
      toReceive: receive,
      ...(pay && { toPay: pay }),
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
