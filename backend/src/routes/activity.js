import { Router } from 'express';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { ActivityLog } from '../models/ActivityLog.js';
import { sendList } from '../utils/paging.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager'));

router.get('/', async (req, res, next) => {
  try {
    const query = ActivityLog.find(withTenantFilter(req)).sort({ createdAt: -1, _id: -1 });
    await sendList(req, res, req.query.limit ? query : query.limit(300));
  } catch (error) {
    next(error);
  }
});

export default router;
