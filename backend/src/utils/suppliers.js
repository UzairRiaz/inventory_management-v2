import mongoose from 'mongoose';
import { Purchase } from '../models/Purchase.js';
import { SupplierEntry } from '../models/SupplierEntry.js';
import { Vendor } from '../models/Vendor.js';
import { bringBack, DELETED } from './deleted.js';
import { exactText } from './paging.js';
import { money } from './values.js';
import { ACTIVE } from './void.js';

const nameKey = (name) => String(name || '').trim().toLowerCase();

/** The saved supplier that purchases made to a typed-in name count for. */
function vendorsByName(vendors) {
  const byName = new Map();
  for (const { _id, name, deletedAt } of vendors) {
    // A supplier in the list goes before a deleted one with the same name.
    if (!deletedAt || !byName.has(nameKey(name))) byName.set(nameKey(name), String(_id));
  }
  return byName;
}

const findVendors = (organization, session) => Vendor.find({ organization }).sort({ name: 1 }).session(session).lean();

/**
 * Every supplier with what we owe them, deleted ones included. A negative `owed` is money they
 * hold for us. Purchases made to a typed-in name count for the saved supplier with that name,
 * or else get their own row.
 */
export async function supplierBalances(organizationId, session = null) {
  const organization = new mongoose.Types.ObjectId(organizationId);
  const vendors = await findVendors(organization, session);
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
  const entries = await SupplierEntry.aggregate([
    { $match: { organization, ...ACTIVE } },
    { $group: { _id: '$vendor', owed: { $sum: '$remainingAmount' } } },
  ]).session(session);

  const rows = new Map();
  const vendorKeyByName = vendorsByName(vendors);
  for (const vendor of vendors) {
    const { _id, name, phone, email, address, isActive, deletedAt } = vendor;
    const advance = money(vendor.advance);
    rows.set(String(_id), { vendorId: _id, name, phone, email, address, isActive, deletedAt, advance, owed: money(-advance), purchases: 0, lastPurchaseAt: null });
  }
  for (const entry of entries) {
    const row = rows.get(String(entry._id));
    row.owed = money(row.owed + entry.owed);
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

/** Uses our advance with one supplier on what we owe them, oldest first. */
async function useAdvance({ vendor, byName, session, paidAt }) {
  const { organization } = vendor;
  const unpaid = { organization, remainingAmount: { $gt: 0 }, ...ACTIVE };
  const theirs = [{ vendor: vendor._id }];
  if (byName.get(nameKey(vendor.name)) === String(vendor._id)) theirs.push({ vendor: null, supplier: exactText(vendor.name) });
  const purchases = await Purchase.find({ ...unpaid, paymentType: 'credit', $or: theirs }).session(session);
  const entries = await SupplierEntry.find({ ...unpaid, vendor: vendor._id }).session(session);

  const dateOf = (record) => record.purchasedAt || record.entryDate;
  const records = [...purchases, ...entries].sort(
    (a, b) => dateOf(a) - dateOf(b) || String(a._id).localeCompare(String(b._id))
  );
  for (const record of records) {
    const amount = money(Math.min(vendor.advance, record.remainingAmount));
    if (amount <= 0) break;
    record.payments.push({ amount, paidAt, note: 'From the supplier account', fromAdvance: true });
    record.paidAmount = money(record.paidAmount + amount);
    record.remainingAmount = money(record.remainingAmount - amount);
    // A purchase that only had the name is linked now, so the money always goes back to this supplier.
    record.vendor = vendor._id;
    await record.save({ session });
    vendor.advance = money(vendor.advance - amount);
  }
  await vendor.save({ session });
}

/**
 * Called after every change to what we owe. Uses advances, so no supplier has an advance and
 * unpaid purchases at the same time. This adds nothing to the cash book: the money was recorded
 * when it was paid. A deleted supplier with a balance comes back, so the money is never hidden.
 */
export async function settleSuppliers(organization, session, paidAt = new Date()) {
  const withAdvance = await Vendor.find({ organization, advance: { $gt: 0 } }).session(session);
  if (withAdvance.length > 0) {
    const byName = vendorsByName(await findVendors(organization, session));
    for (const vendor of withAdvance) await useAdvance({ vendor, byName, session, paidAt });
  }

  if (!(await Vendor.exists({ organization, ...DELETED }).session(session))) return;
  for (const row of await supplierBalances(organization, session)) {
    if (row.deletedAt && row.owed !== 0) await bringBack(Vendor, row.vendorId, session);
  }
}

export const advanceUsedOn = (record) =>
  money(record.payments.filter((payment) => payment.fromAdvance).reduce((sum, payment) => sum + payment.amount, 0));

/** Adds to our advance with the supplier, or puts back what a purchase or entry took from it. */
export async function returnAdvance({ record, amount, session }) {
  if (!(amount > 0)) return;
  await Vendor.updateOne(
    { _id: record.vendor, organization: record.organization },
    { $inc: { advance: amount } },
    { session }
  );
}

/**
 * Takes a cancelled debit out of the advance. What was already used is owed again, newest
 * first. Call `settleSuppliers` afterwards, because a whole payment is undone each time.
 */
export async function takeBackAdvance({ entry, session }) {
  const { organization, amount } = entry;
  const vendor = await Vendor.findOne({ _id: entry.vendor, organization }).session(session);
  const used = { organization, vendor: vendor._id, 'payments.fromAdvance': true, ...ACTIVE };
  const purchases = await Purchase.find(used).session(session);
  const entries = await SupplierEntry.find(used).session(session);
  const uses = [...purchases, ...entries]
    .flatMap((record) => record.payments.filter((payment) => payment.fromAdvance).map((payment) => ({ record, payment })))
    .sort((a, b) => b.payment.paidAt - a.payment.paidAt || String(b.payment._id).localeCompare(String(a.payment._id)));

  for (const { record, payment } of uses) {
    if (money(vendor.advance) >= amount) break;
    vendor.advance = money(vendor.advance + payment.amount);
    record.paidAmount = money(record.paidAmount - payment.amount);
    record.remainingAmount = money(record.remainingAmount + payment.amount);
    payment.deleteOne();
    await record.save({ session });
  }
  vendor.advance = money(vendor.advance - amount);
  await vendor.save({ session });
}
