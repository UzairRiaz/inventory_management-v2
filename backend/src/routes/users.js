import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { User } from '../models/User.js';
import { logActivity } from '../utils/activity.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { hashPassword } from '../utils/passwords.js';

const router = Router();
const MANAGED_ROLES = ['manager', 'staff'];

router.use(requireAuth);
router.use(requireTenant);

/** Admins manage managers and staff, not themselves or other admins. */
async function findManagedUser(req) {
  const user = await User.findOne(withTenantFilter(req, { _id: req.params.id }));
  if (!user) throw notFound('User not found');
  if (!MANAGED_ROLES.includes(user.role)) throw forbidden('Admin accounts cannot be changed here');
  return user;
}

router.get('/', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const users = await User.find(withTenantFilter(req)).sort({ createdAt: -1 });
    res.json(users);
  } catch (error) {
    next(error);
  }
});

router.post('/', requireRoles('admin'), async (req, res, next) => {
  try {
    const targetRole = req.body.role || 'staff';
    if (!MANAGED_ROLES.includes(targetRole)) {
      throw forbidden('Admins can only create manager/staff users');
    }
    if (!req.body.password) throw badRequest('password is required');

    const user = await User.create({
      organization: new mongoose.Types.ObjectId(req.tenant.organizationId),
      name: req.body.name,
      email: req.body.email,
      passwordHash: await hashPassword(req.body.password),
      role: targetRole,
    });

    await logActivity(req, 'USER_CREATE', 'User', user._id, {
      userEmail: user.email,
      role: user.role,
    });

    res.status(201).json(user);
  } catch (error) {
    next(error);
  }
});

router.put('/:id', requireRoles('admin'), async (req, res, next) => {
  try {
    const user = await findManagedUser(req);
    const { name, role, isActive } = req.body;

    if (role !== undefined && !MANAGED_ROLES.includes(role)) throw badRequest('Role must be manager or staff');
    if (name !== undefined) user.name = name;
    if (role !== undefined) user.role = role;
    if (isActive !== undefined) user.isActive = Boolean(isActive);
    await user.save();

    await logActivity(req, 'USER_UPDATE', 'User', user._id, { userEmail: user.email });
    res.json(user);
  } catch (error) {
    next(error);
  }
});

router.post('/:id/password', requireRoles('admin'), async (req, res, next) => {
  try {
    const user = await findManagedUser(req);
    user.passwordHash = await hashPassword(req.body.password);
    user.passwordChangedAt = new Date();
    user.failedLogins = 0;
    user.lockedUntil = undefined;
    await user.save();

    await logActivity(req, 'USER_PASSWORD_RESET', 'User', user._id, { userEmail: user.email });
    res.json({ message: 'Password updated' });
  } catch (error) {
    next(error);
  }
});

export default router;
