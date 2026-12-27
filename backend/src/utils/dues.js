import mongoose from 'mongoose';
import { Customer } from '../models/Customer.js';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { Sale } from '../models/Sale.js';
import { bringBack } from './deleted.js';
import { badRequest } from './errors.js';
import { money } from './values.js';
import { ACTIVE } from './void.js';

/** What a customer owes, oldest first: the opening balance, then unpaid credit sales. */
export async function loadDues(customer, session = null) {
  const sales = await Sale.find({
    organization: customer.organization,
    customer: customer._id,
    paymentType: 'credit',
    remainingAmount: { $gt: 0 },
    ...ACTIVE,
  })
    .sort({ soldAt: 1, _id: 1 })
    .session(session);

  const dues = sales.map((sale) => ({
    kind: 'sale',
    sale: String(sale._id),
    date: sale.soldAt,
    total: sale.sellingTotal,
    due: money(sale.remainingAmount),
  }));
  const opening = money(customer.openingBalance);
  if (opening > 0) dues.unshift({ kind: 'opening', due: opening });
  return { dues, total: money(dues.reduce((sum, row) => sum + row.due, 0)), sales };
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
  const keyOf = (row) => (row.kind === 'opening' ? 'opening' : `sale:${row.sale}`);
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
 * Writes the applied parts of a split onto the opening balance and the sales.
 * `details` are the fields every one of these payments shares.
 */
export async function payDues({ customer, split, sales, details, session }) {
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
      const sale = sales.find((row) => String(row._id) === part.sale);
      sale.payments.push({ amount: part.applied, ...details });
      sale.amountPaid = money(sale.amountPaid + part.applied);
      sale.remainingAmount = money(sale.remainingAmount - part.applied);
      await sale.save({ session });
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

  const { dues, total, sales } = await loadDues(customer, session);
  if (customer.deletedAt && total !== money(customer.advance)) await bringBack(Customer, customer._id, session);
  const amount = money(Math.min(customer.advance, total));
  if (amount <= 0) return;
  customer.advance = money(customer.advance - amount);
  await payDues({
    customer,
    sales,
    split: splitOldestFirst(amount, dues),
    details: { paidAt, note: 'From advance', fromAdvance: true },
    session,
  });
}

export const advanceUsedOn = (sale) =>
  money(sale.payments.filter((payment) => payment.fromAdvance).reduce((sum, payment) => sum + payment.amount, 0));

/** Puts money that a sale took from the advance back. */
export async function returnAdvance({ sale, amount, session }) {
  if (!(amount > 0)) return;
  await Customer.updateOne(
    { _id: sale.customer, organization: sale.organization },
    { $inc: { advance: amount } },
    { session }
  );
}

/**
 * Every customer with what they owe. A negative total is money they paid in advance. Deleted
 * customers are left out, unless they have a balance. Old credit sales made to a typed-in name
 * have no customer record, so they get their own row with `customerId: null`.
 */
export async function customerBalances(organizationId) {
  const organization = new mongoose.Types.ObjectId(organizationId);
  const [customers, sales] = await Promise.all([
    Customer.find({ organization }).sort({ name: 1 }).lean(),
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
  const rows = customers.map((customer) => {
    const row = byCustomer.get(String(customer._id));
    const opening = money(customer.openingBalance);
    const credit = money(row?.credit);
    return {
      customerId: customer._id,
      name: customer.name,
      phone: customer.phone,
      address: customer.address,
      openingBalance: opening,
      creditSales: credit,
      advance: money(customer.advance),
      total: money(opening + credit - money(customer.advance)),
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
