import mongoose from 'mongoose';
import { Purchase } from '../models/Purchase.js';
import { Vendor } from '../models/Vendor.js';
import { bringBack, DELETED } from './deleted.js';
import { money } from './values.js';
import { ACTIVE } from './void.js';

const nameKey = (name) => String(name || '').trim().toLowerCase();

/**
 * Every supplier with what we owe them, deleted ones included. Purchases made to a typed-in
 * name count for the saved supplier with that name, or else get their own row.
 */
export async function supplierBalances(organizationId, session = null) {
  const organization = new mongoose.Types.ObjectId(organizationId);
  const vendors = await Vendor.find({ organization }).sort({ name: 1 }).session(session).lean();
  const totals = await Purchase.aggregate([
    { $match: { organization, ...ACTIVE } },
    {
      $group: {
        _id: { vendor: '$vendor', supplier: '$supplier' },
        owed: { $sum: { $cond: [{ $eq: ['$paymentType', 'credit'] }, '$remainingAmount', 0] } },
        purchases: { $sum: 1 },
        lastPurchaseAt: { $max: '$purchasedAt' },
      },
    },
  ]).session(session);

  const rows = new Map();
  const vendorKeyByName = new Map();
  for (const vendor of vendors) {
    const { _id, name, phone, email, address, isActive, deletedAt } = vendor;
    rows.set(String(_id), { vendorId: _id, name, phone, email, address, isActive, deletedAt, owed: 0, purchases: 0, lastPurchaseAt: null });
    // A supplier in the list goes before a deleted one with the same name.
    if (!deletedAt || !vendorKeyByName.has(nameKey(name))) vendorKeyByName.set(nameKey(name), String(_id));
  }
  for (const total of totals) {
    const name = String(total._id.supplier || '').trim();
    const vendorKey = total._id.vendor ? String(total._id.vendor) : vendorKeyByName.get(nameKey(name));
    const key = vendorKey && rows.has(vendorKey) ? vendorKey : `name:${nameKey(name)}`;
    if (!rows.has(key)) {
      rows.set(key, { vendorId: null, name: name || 'No supplier name', supplier: name, owed: 0, purchases: 0, lastPurchaseAt: null });
    }
    const row = rows.get(key);
    row.owed = money(row.owed + total.owed);
    row.purchases += total.purchases;
    if (!row.lastPurchaseAt || total.lastPurchaseAt > row.lastPurchaseAt) row.lastPurchaseAt = total.lastPurchaseAt;
  }
  return [...rows.values()];
}

/** A deleted supplier we owe again comes back, so the money is never hidden. */
export async function bringBackOwedSuppliers(organization, session = null) {
  if (!(await Vendor.exists({ organization, ...DELETED }).session(session))) return;
  for (const row of await supplierBalances(organization, session)) {
    if (row.deletedAt && row.owed > 0) await bringBack(Vendor, row.vendorId, session);
  }
}
