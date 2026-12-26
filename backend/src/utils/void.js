/** Records are voided, never deleted: they stay in the database but leave every total. */
export const voidDetailFields = {
  voidedAt: { type: Date },
  voidedBy: { type: String, trim: true },
  voidReason: { type: String, trim: true, maxlength: 500 },
};

export const voidFields = {
  status: { type: String, enum: ['active', 'void'], default: 'active' },
  ...voidDetailFields,
};

/** Matches records that count. Records saved before voiding existed have no status. */
export const ACTIVE = { status: { $ne: 'void' } };

export const actorName = (req) => req.auth.name || req.auth.email || 'Unknown';

export function voidDetails(req) {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
  return { voidedAt: new Date(), voidedBy: actorName(req), voidReason: reason || undefined };
}
