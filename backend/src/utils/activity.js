import { ActivityLog } from '../models/ActivityLog.js';

const SECRET_KEY = /password|token|secret/i;

/** Copies a value without any field that could hold a password or token. */
export function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SECRET_KEY.test(key))
        .map(([key, entry]) => [key, withoutSecrets(entry)])
    );
  }
  return value;
}

export async function logActivity(req, actionType, resourceType, resourceId, details = {}) {
  if (!req?.tenant?.organizationId || !req?.auth) {
    return;
  }

  const hasBody = req.body && Object.keys(req.body).length > 0;

  await ActivityLog.create({
    organization: req.tenant.organizationId,
    actorId: req.auth.sub,
    actorName: req.auth.name || req.auth.email || 'Unknown',
    actorRole: req.auth.role,
    actionType,
    resourceType,
    resourceId: String(resourceId),
    details: withoutSecrets(hasBody ? { ...details, requestData: req.body } : details),
  });
}
