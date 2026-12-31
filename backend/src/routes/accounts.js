import { Router } from 'express';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant } from '../middleware/tenant.js';
import { chartRows, expenseSummary, salesSummary, stockValue, toPay, toReceive } from '../utils/accounts.js';
import { loadDrawer } from '../utils/drawer.js';
import { dateRange, money } from '../utils/values.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager'));

// GET /api/accounts/now — what is owed both ways, the stock at cost and the cash in the drawer
router.get('/now', async (req, res, next) => {
  try {
    const [receive, pay, stock, { last, expected }] = await Promise.all([
      toReceive(req),
      toPay(req),
      stockValue(req),
      loadDrawer(req, new Date()),
    ]);
    res.json({
      toReceive: receive,
      toPay: pay,
      stock,
      // Unknown until the cash is counted for the first time.
      drawer: last ? { expected, countedAt: last.countedAt } : null,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/accounts/period?from&to — profit after expenses, money in and out, and the rows for the charts
router.get('/period', async (req, res, next) => {
  try {
    const range = dateRange(req.query);
    const [sales, { expenses, ownerTook }, chart] = await Promise.all([
      salesSummary(req, range),
      expenseSummary(req, range),
      chartRows(req, range),
    ]);
    const total = (name) => money(chart.rows.reduce((sum, row) => sum + row[name], 0));
    res.json({
      sales,
      expenses,
      ownerTook,
      profitAfterExpenses: money(sales.profit - expenses.total),
      cash: { in: total('in'), out: total('out') },
      chart,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
