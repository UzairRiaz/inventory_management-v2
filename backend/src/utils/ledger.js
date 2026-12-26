import mongoose from 'mongoose';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { Purchase } from '../models/Purchase.js';
import { Sale } from '../models/Sale.js';
import { readMethod } from './method.js';
import { voidDetails } from './void.js';

/** Records money in (credit) or out (debit) that came from a sale, payment or purchase. */
export async function addCashEntry({ req, session, ...entry }) {
  const [created] = await LedgerEntry.create(
    [
      {
        organization: new mongoose.Types.ObjectId(req.tenant.organizationId),
        createdBy: new mongoose.Types.ObjectId(req.auth.sub),
        source: 'auto',
        method: readMethod(req),
        ...entry,
      },
    ],
    { session }
  );
  return created._id;
}

export async function voidCashEntries({ req, session, ids }) {
  const entries = ids.filter(Boolean);
  if (entries.length === 0) return;
  await LedgerEntry.updateMany(
    { _id: { $in: entries }, organization: req.tenant.organizationId },
    { $set: { status: 'void', ...voidDetails(req) } },
    { session }
  );
}

/**
 * Ids of the entries that came from a sale, payment or purchase. Entries saved before
 * `source` existed are recognised by the payment that points to them.
 */
export async function findAutomaticEntries(organizationId, entries) {
  const automatic = new Set();
  const unknown = [];
  for (const entry of entries) {
    if (entry.source === 'auto' || entry.source === 'backfill') automatic.add(String(entry._id));
    else unknown.push(entry._id);
  }
  if (unknown.length === 0) return automatic;

  const organization = new mongoose.Types.ObjectId(organizationId);
  const linked = await Promise.all([
    Sale.distinct('payments.ledgerEntry', { organization, 'payments.ledgerEntry': { $in: unknown } }),
    Purchase.distinct('payments.ledgerEntry', { organization, 'payments.ledgerEntry': { $in: unknown } }),
    CustomerPayment.distinct('ledgerEntry', { organization, ledgerEntry: { $in: unknown } }),
  ]);
  const asked = new Set(unknown.map(String));
  linked.flat().map(String).filter((id) => asked.has(id)).forEach((id) => automatic.add(id));
  return automatic;
}
