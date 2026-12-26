import { Router } from 'express';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant } from '../middleware/tenant.js';
import { Organization } from '../models/Organization.js';
import { logActivity } from '../utils/activity.js';
import { notFound } from '../utils/errors.js';

const router = Router();
const FIELDS = ['phone', 'address', 'billNote'];

router.use(requireAuth);
router.use(requireTenant);

const details = (shop) => ({ name: shop.name, code: shop.code, ...Object.fromEntries(FIELDS.map((key) => [key, shop[key] || ''])) });

// GET /api/shop — the shop's own details, as printed on bills
router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const shop = await Organization.findById(req.tenant.organizationId).lean();
    if (!shop) throw notFound('Shop not found');
    res.json(details(shop));
  } catch (error) {
    next(error);
  }
});

// PUT /api/shop {phone?, address?, billNote?}
router.put('/', requireRoles('admin'), async (req, res, next) => {
  try {
    const changes = Object.fromEntries(FIELDS.filter((key) => req.body[key] !== undefined).map((key) => [key, String(req.body[key])]));
    const shop = await Organization.findByIdAndUpdate(req.tenant.organizationId, { $set: changes }, { new: true, runValidators: true });
    if (!shop) throw notFound('Shop not found');
    await logActivity(req, 'SHOP_UPDATE', 'Organization', shop._id);
    res.json(details(shop));
  } catch (error) {
    next(error);
  }
});

export default router;
