import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { CashClosing } from '../models/CashClosing.js';
import { logActivity } from '../utils/activity.js';
import { loadDrawer } from '../utils/drawer.js';
import { badRequest } from '../utils/errors.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { sendList } from '../utils/paging.js';
import { money, nonNegativeNumber } from '../utils/values.js';
import { actorName } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager'));

// GET /api/closings/current — what should be in the drawer now, and who took the cash
router.get('/current', async (req, res, next) => {
  try {
    res.json(await loadDrawer(req, new Date()));
  } catch (error) {
    next(error);
  }
});

// GET /api/closings?limit&page — earlier counts, newest first
router.get('/', async (req, res, next) => {
  try {
    await sendList(req, res, CashClosing.find(withTenantFilter(req)).sort({ countedAt: -1 }));
  } catch (error) {
    next(error);
  }
});

// POST /api/closings {counted, takenOut?, note?, clientRequestId?}
router.post('/', async (req, res, next) => {
  try {
    if (req.body.counted === undefined || req.body.counted === '') throw badRequest('Enter the cash you counted');
    const counted = money(nonNegativeNumber(req.body.counted, 'Cash counted'));
    const takenOut = money(nonNegativeNumber(req.body.takenOut || 0, 'Cash taken out'));
    if (takenOut > counted) throw badRequest('You cannot take out more than you counted');

    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const clientRequestId = readClientRequestId(req);
    const { doc: closing, created } = await createOnce(CashClosing, organization, clientRequestId, async () => {
      const countedAt = new Date();
      const { last, cashIn, cashOut, expected } = await loadDrawer(req, countedAt);
      return CashClosing.create({
        organization,
        countedAt,
        previous: last ? { countedAt: last.countedAt, left: last.left } : undefined,
        cashIn,
        cashOut,
        expected,
        counted,
        difference: expected === undefined ? 0 : money(counted - expected),
        takenOut,
        left: money(counted - takenOut),
        note: req.body.note,
        countedBy: actorName(req),
        clientRequestId,
      });
    });

    if (created) {
      await logActivity(req, 'CASH_CLOSING', 'CashClosing', closing._id, {
        counted,
        difference: closing.difference,
        takenOut,
      });
    }
    res.status(created ? 201 : 200).json(closing);
  } catch (error) {
    next(error);
  }
});

export default router;
