import mongoose from 'mongoose';
import { AccountEntry } from '../models/AccountEntry.js';
import { Customer } from '../models/Customer.js';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { Sale } from '../models/Sale.js';
import { bringBack } from './deleted.js';
import { badRequest } from './errors.js';
import { money } from './values.js';
import { ACTIVE, voidDetails } from './void.js';

/**
 * What a customer owes, oldest first: the opening balance, then unpaid credit sales and
 * debit entries. `records` are the sales and entries themselves.
 */
export async function loadDues(customer, session = null) {
  const unpaid = { organization: customer.organization, customer: customer._id, remainingAmount: { $gt: 0 }, ...ACTIVE };
  const sales = await Sale.find({ ...unpaid, paymentType: 'credit' }).session(session);
  const entries = await AccountEntry.find(unpaid).session(session);

  const dues = [
    ...sales.map((sale) => ({
      kind: 'sale',
      sale: String(sale._id),
      date: sale.soldAt,
      total: sale.sellingTotal,
      due: money(sale.remainingAmount),
    })),
    ...entries.map((entry) => ({
      kind: 'entry',
      entry: String(entry._id),
      description: entry.description,
      date: entry.entryDate,
      total: entry.amount,
      due: money(entry.remainingAmount),
    })),
  ].sort((a, b) => a.date - b.date || a[a.kind].localeCompare(b[b.kind]));
  const opening = money(customer.openingBalance);
  if (opening > 0) dues.unshift({ kind: 'opening', due: opening });
  return { dues, total: money(dues.reduce((sum, row) => sum + row.due, 0)), records: [...sales, ...entries] };
}

/** Splits an amount across the dues, clearing the oldest first. */
export function splitOldestFirst(amount, dues) {
  let left = money(amount);
  return dues.map((row) => {
    const applied = money(Math.min(left, row.due));
    left = money(left - applied);
    return { ...row, applied };
  });
}

/** Checks a split entered by hand and returns it in the same shape as splitOldestFirst. */
export function applyChosenSplit(amount, dues, allocations) {
  const keyOf = (row) => (row.kind === 'opening' ? 'opening' : `${row.kind}:${row[row.kind]}`);
  const chosen = new Map();
  for (const row of allocations) {
    const value = money(row.amount);
    if (!(value >= 0)) throw badRequest('Each part of the split must be a valid amount');
    if (value > 0) chosen.set(keyOf(row), money((chosen.get(keyOf(row)) || 0) + value));
  }

  const rows = dues.map((row) => {
    const applied = chosen.get(keyOf(row)) || 0;
    chosen.delete(keyOf(row));
    if (applied > row.due) throw badRequest(`The split puts ${applied} on a balance of ${row.due}`);
    return { ...row, applied };
  });

  if (chosen.size > 0) throw badRequest('The balance has changed. Please check the split again.');
  if (money(rows.reduce((sum, row) => sum + row.applied, 0)) !== money(amount)) {
    throw badRequest('The split must add up to the amount received');
  }
  return rows;
}

/**
 * Writes the applied parts of a split onto the opening balance, the sales and the entries.
 * `details` are the fields every one of these payments shares.
 */
export async function payDues({ customer, split, records, details, session }) {
  for (const part of split.filter((row) => row.applied > 0)) {
    if (part.kind === 'opening') {
      const openingBalanceBefore = money(customer.openingBalance);
      const openingBalanceAfter = money(openingBalanceBefore - part.applied);
      customer.openingBalance = openingBalanceAfter;
      await CustomerPayment.create(
        [
          {
            organization: customer.organization,
            customer: customer._id,
            customerName: customer.name,
            amount: part.applied,
            openingBalanceBefore,
            openingBalanceAfter,
            ...details,
          },
        ],
        { session }
      );
    } else {
      const record = records.find((row) => String(row._id) === part[part.kind]);
      record.payments.push({ amount: part.applied, ...details });
      record.amountPaid = money(record.amountPaid + part.applied);
      record.remainingAmount = money(record.remainingAmount - part.applied);
      await record.save({ session });
    }
  }
  await customer.save({ session });
}

/**
 * Uses the customer's advance on whatever they owe, oldest first. Called after every
 * change, so nobody has an advance and unpaid sales at the same time. It adds nothing to
 * the cash book: the money was recorded when it was received.
 *
 * A deleted customer who has a balance again comes back, so the money is never hidden.
 */
export async function useAdvance({ organization, customerId, session, paidAt = new Date() }) {
  if (!customerId) return;
  const customer = await Customer.findOne({ _id: customerId, organization }).session(session);
  if (!customer || !(customer.advance > 0 || customer.deletedAt)) return;

  const { dues, total, records } = await loadDues(customer, session);
  if (customer.deletedAt && total !== money(customer.advance)) await bringBack(Customer, customer._id, session);
  const amount = money(Math.min(customer.advance, total));
  if (amount <= 0) return;
  customer.advance = money(customer.advance - amount);
  await payDues({
    customer,
    records,
    split: splitOldestFirst(amount, dues),
    details: { paidAt, note: 'From advance', fromAdvance: true },
    session,
  });
}

export const advanceUsedOn = (sale) =>
  money(sale.payments.filter((payment) => payment.fromAdvance).reduce((sum, payment) => sum + payment.amount, 0));

/** Puts money that a sale or an entry took from the advance back. */
export async function returnAdvance({ record, amount, session }) {
  if (!(amount > 0)) return;
  await Customer.updateOne(
    { _id: record.customer, organization: record.organization },
    { $inc: { advance: amount } },
    { session }
  );
}

/**
 * Takes a cancelled credit out of the advance. What was already used on dues is owed again,
 * newest first. Call `useAdvance` afterwards, because a whole payment is undone each time.
 */
export async function takeBackAdvance({ req, organization, customerId, amount, session }) {
  const customer = await Customer.findOne({ _id: customerId, organization }).session(session);
  const mine = { organization, customer: customerId, ...ACTIVE };
  const used = { ...mine, 'payments.fromAdvance': true };
  // The money for a sale changed to cash is settled, so that one stays as it is.
  const sales = await Sale.find({ ...used, paymentType: 'credit' }).session(session);
  const entries = await AccountEntry.find(used).session(session);
  const opening = await CustomerPayment.find({ ...mine, fromAdvance: true }).session(session);

  const uses = [
    ...[...sales, ...entries].flatMap((record) =>
      record.payments.filter((payment) => payment.fromAdvance).map((payment) => ({ record, payment }))
    ),
    ...opening.map((payment) => ({ payment })),
  ].sort((a, b) => b.payment.paidAt - a.payment.paidAt || String(b.payment._id).localeCompare(String(a.payment._id)));

  for (const { record, payment } of uses) {
    if (money(customer.advance) >= amount) break;
    customer.advance = money(customer.advance + payment.amount);
    if (record) {
      record.amountPaid = money(record.amountPaid - payment.amount);
      record.remainingAmount = money(record.remainingAmount + payment.amount);
      payment.deleteOne();
      await record.save({ session });
    } else {
      customer.openingBalance = money(customer.openingBalance + payment.amount);
      payment.set({ status: 'void', ...voidDetails(req) });
      await payment.save({ session });
    }
  }
  if (money(customer.advance) < amount) {
    throw badRequest('This was used on a sale that was changed to Cash. Change it back to Credit, then cancel this entry.');
  }
  customer.advance = money(customer.advance - amount);
  await customer.save({ session });
}

/**
 * Every customer with what they owe. A negative total is money they paid in advance. Deleted
 * customers are left out, unless they have a balance. Old credit sales made to a typed-in name
 * have no customer record, so they get their own row with `customerId: null`.
 */
export async function customerBalances(organizationId) {
  const organization = new mongoose.Types.ObjectId(organizationId);
  const [customers, entries, sales] = await Promise.all([
    Customer.find({ organization }).sort({ name: 1 }).lean(),
    AccountEntry.aggregate([
      { $match: { organization, ...ACTIVE } },
      { $group: { _id: '$customer', due: { $sum: '$remainingAmount' } } },
    ]),
    Sale.aggregate([
      { $match: { organization, ...ACTIVE } },
      {
        $group: {
          _id: { customer: '$customer', name: { $cond: [{ $ifNull: ['$customer', false] }, null, '$customerName'] } },
          credit: { $sum: { $cond: [{ $eq: ['$paymentType', 'credit'] }, '$remainingAmount', 0] } },
          lastSaleAt: { $max: '$soldAt' },
        },
      },
    ]),
  ]);

  const byCustomer = new Map(sales.filter((row) => row._id.customer).map((row) => [String(row._id.customer), row]));
  const entriesOf = new Map(entries.map((row) => [String(row._id), money(row.due)]));
  const rows = customers.map((customer) => {
    const row = byCustomer.get(String(customer._id));
    const opening = money(customer.openingBalance);
    const credit = money(row?.credit);
    const debits = entriesOf.get(String(customer._id)) || 0;
    return {
      customerId: customer._id,
      name: customer.name,
      phone: customer.phone,
      address: customer.address,
      openingBalance: opening,
      creditSales: credit,
      entries: debits,
      advance: money(customer.advance),
      total: money(opening + credit + debits - money(customer.advance)),
      lastSaleAt: row?.lastSaleAt || null,
      deletedAt: customer.deletedAt,
    };
  });
  const saved = rows.filter((row) => row.total !== 0 || !row.deletedAt);
  const unsaved = sales
    .filter((row) => !row._id.customer && money(row.credit) > 0)
    .map((row) => ({
      customerId: null,
      name: row._id.name,
      openingBalance: 0,
      creditSales: money(row.credit),
      total: money(row.credit),
      lastSaleAt: row.lastSaleAt,
    }));
  return [...saved, ...unsaved];
}
