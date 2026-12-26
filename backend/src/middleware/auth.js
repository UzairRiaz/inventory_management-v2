import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';
import { hideCosts } from '../utils/costs.js';

function getTokenFromHeader(req) {
  const authHeader = req.header('authorization') || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return null;
  }

  return authHeader.slice(7).trim();
}

export async function requireAuth(req, res, next) {
  const token = getTokenFromHeader(req);
  if (!token) {
    return res.status(401).json({ message: 'Missing Bearer token' });
  }

  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET);
  } catch (_error) {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }

  if (claims.role === 'superadmin') {
    req.auth = claims;
    return next();
  }

  // Checked on every request so deactivating a user or changing their role or
  // password takes effect at once instead of when their token expires.
  try {
    const user = await User.findById(claims.sub).select('name role isActive passwordChangedAt').lean();
    const changedAt = user?.passwordChangedAt ? Math.floor(user.passwordChangedAt.getTime() / 1000) : 0;

    if (!user || user.isActive === false || claims.iat < changedAt) {
      return res.status(401).json({ message: 'Your session has ended. Please log in again.' });
    }

    req.auth = { ...claims, role: user.role, name: user.name };
    if (user.role === 'staff') hideCosts(res);
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    const role = req.auth?.role;
    if (!role || !allowedRoles.includes(role)) {
      return res.status(403).json({
        message: `Access denied. Required role: ${allowedRoles.join(' or ')}`,
      });
    }
    return next();
  };
}

export const requireSuperadmin = requireRoles('superadmin');
