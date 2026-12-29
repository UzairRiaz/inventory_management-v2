import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { AccountEntry } from '../models/AccountEntry.js';
import { Customer } from '../models/Customer.js';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { Receipt } from '../models/Receipt.js';
import { Sale } from '../models/Sale.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted } from '../utils/deleted.js';
import { applyChosenSplit, loadDues, payDues, splitOldestFirst, useAdvance } from '../utils/dues.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { containsText, readPaging } from '../utils/paging.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, dateRange, money, positiveNumber } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager', 'staff'));

async function findCustomer(req, id, session = null) {
  if (!id) throw badRequest('Select a customer');
  const customer = await Customer.findOne(withTenantFilter(req, { _id: id })).session(session);
  if (!customer) throw notFound('Customer not found');
  return customer;
}

// GET /api/receipts?from&to&q&limit&page — every customer payment, however it was entered
router.get('/', async (req, res, next) => {
  try {
    const { limit, skip, page } = readPaging({ limit: 50, ...req.query });
    const paidAt = dateRange(req.query);
    const customerName = containsText(req.query.q);
    const scope = withTenantFilter(req, { ...ACTIVE, ...(customerName && { customerName }) });
    const inRange = paidAt ? [{ $match: { paidAt } }] : [];

    const rows = await Sale.aggregate([
      { $match: { ...scope, 'payments.0': { $exists: true }, ...(paidAt && { 'payments.paidAt': paidAt }) } },
      { $unwind: '$payments' },
      // Counted when the advance itself was received.
      { $match: { 'payments.fromAdvance': { $ne: true } } },
      {
        $project: {
          customer: 1,
          customerName: 1,
          receipt: '$payments.receipt',
          payment: '$payments._id',
          paidAt: '$payments.paidAt',
          amount: '$payments.amount',
          note: '$payments.note',
          method: '$payments.method',
          receivedBy: '$payments.receivedBy',
          kind: 'sale',
          sale: '$_id',
          atSale: { $eq: ['$payments.paidAt', '$soldAt'] },
        },
      },
      {
        $unionWith: {
          coll: CustomerPayment.collection.name,
          pipeline: [
            { $match: { ...scope, fromAdvance: { $ne: true } } },
            {
              $project: {
                customer: 1,
                customerName: 1,
                receipt: 1,
                payment: '$_id',
                paidAt: 1,
                amount: 1,
                note: 1,
                method: 1,
                receivedBy: 1,
                kind: 'opening',
              },
            },
          ],
        },
      },
      {
        $unionWith: {
          coll: AccountEntry.collection.name,
          pipeline: [
            { $match: { ...scope, 'payments.0': { $exists: true } } },
            { $unwind: '$payments' },
            { $match: { 'payments.fromAdvance': { $ne: true } } },
            {
              $project: {
                customer: 1,
                customerName: 1,
                receipt: '$payments.receipt',
                payment: '$payments._id',
                paidAt: '$payments.paidAt',
                amount: '$payments.amount',
                note: '$payments.note',
                method: '$payments.method',
                receivedBy: '$payments.receivedBy',
                kind: 'entry',
                entry: '$_id',
              },
            },
          ],
        },
      },
      {
        $unionWith: {
          coll: Receipt.collection.name,
          pipeline: [
            { $match: { ...scope, 'allocations.kind': 'advance' } },
            { $unwind: '$allocations' },
            { $match: { 'allocations.kind': 'advance' } },
            {
              $project: {
                customer: 1,
                customerName: 1,
                receipt: '$_id',
                payment: '$_id',
                paidAt: 1,
                amount: '$allocations.amount',
                note: 1,
                method: 1,
                receivedBy: 1,
                kind: 'advance',
              },
            },
          ],
        },
      },
      ...inRange,
      {
        $group: {
          _id: { $ifNull: ['$receipt', '$payment'] },
          receipt: { $first: '$receipt' },
          customer: { $first: '$customer' },
          customerName: { $first: '$customerName' },
          paidAt: { $first: '$paidAt' },
          note: { $first: '$note' },
          method: { $first: '$method' },
          receivedBy: { $first: '$receivedBy' },
          amount: { $sum: '$amount' },
          atSale: { $max: '$atSale' },
          parts: { $push: { kind: '$kind', sale: '$sale', entry: '$entry', payment: '$payment', amount: '$amount' } },
        },
      },
      { $sort: { paidAt: -1, _id: -1 } },
      { $skip: skip },
      { $limit: limit + 1 },
    ]);

    res.json({
      items: rows.slice(0, limit).map((row) => ({ ...row, amount: money(row.amount) })),
      page,
      hasMore: rows.length > limit,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/receipts/preview {customerId, amount?} — what is owed, and the oldest-first split.
// `advance` is the part above what is owed. A negative balance is money paid in advance.
router.post('/preview', async (req, res, next) => {
  try {
    const customer = await findCustomer(req, req.body.customerId);
    assertNotDeleted(customer);
    const { dues, total } = await loadDues(customer);
    const hasAmount = req.body.amount !== undefined && req.body.amount !== null && req.body.amount !== '';
    const amount = hasAmount ? money(positiveNumber(req.body.amount, 'Amount received')) : 0;

    res.json({
      customer: { _id: customer._id, name: customer.name, phone: customer.phone },
      total,
      amount,
      advance: money(Math.max(0, amount - total)),
      balanceAfter: money(total - money(customer.advance) - amount),
      heldAdvance: money(customer.advance),
      split: splitOldestFirst(amount, dues),
    });
  } catch (error) {
    next(error);
  }
});

async function createReceipt(req, session) {
  const customer = await findCustomer(req, req.body.customerId, session);
  assertNotDeleted(customer);
  const amount = money(positiveNumber(req.body.amount, 'Amount received'));
  const paidAt = dateOr(req.body.paidAt, new Date());
  const { note, allocations } = req.body;

  const { dues, total, records } = await loadDues(customer, session);
  // Whatever is above the dues is kept for the customer's next credit sale.
  const extra = money(Math.max(0, amount - total));
  const split = Array.isArray(allocations)
    ? applyChosenSplit(money(amount - extra), dues, allocations.filter((row) => row.kind !== 'advance'))
    : splitOldestFirst(amount, dues);

  const receipt = new Receipt({
    organization: customer.organization,
    customer: customer._id,
    customerName: customer.name,
    amount,
    paidAt,
    note,
    receivedBy: actorName(req),
    method: readMethod(req),
    allocations: [
      ...split.filter((row) => row.applied > 0).map(({ kind, sale, entry, applied }) => ({ kind, sale, entry, amount: applied })),
      ...(extra > 0 ? [{ kind: 'advance', amount: extra }] : []),
    ],
    clientRequestId: readClientRequestId(req),
  });

  const ledgerEntry = await addCashEntry({
    req,
    session,
    type: 'credit',
    category: 'customer payment',
    amount,
    entryDate: paidAt,
    description: `Payment received from ${customer.name}`,
    linkedReceipt: receipt._id,
  });
  receipt.ledgerEntry = ledgerEntry;

  customer.advance = money(customer.advance + extra);
  await payDues({
    customer,
    split,
    records,
    details: { paidAt, note, method: receipt.method, receivedBy: receipt.receivedBy, ledgerEntry, receipt: receipt._id },
    session,
  });

  return receipt.save({ session });
}

// POST /api/receipts {customerId, amount, allocations?, paidAt?, note?, clientRequestId?}
router.post('/', async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { doc: receipt, created } = await createOnce(Receipt, organization, readClientRequestId(req), () =>
      withTransaction((session) => createReceipt(req, session))
    );

    if (created) {
      await logActivity(req, 'RECEIPT_CREATE', 'Receipt', receipt._id, {
        customerName: receipt.customerName,
        amount: receipt.amount,
      });
    }

    const customer = await findCustomer(req, receipt.customer);
    const { total } = await loadDues(customer);
    res.status(created ? 201 : 200).json({ ...receipt.toObject(), balanceAfter: money(total - money(customer.advance)) });
  } catch (error) {
    next(error);
  }
});

async function voidReceipt(req, session) {
  const receipt = await Receipt.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
  if (!receipt) throw notFound('Payment not found');
  if (receipt.status === 'void') throw badRequest('This payment has already been cancelled');

  const advance = money(receipt.allocations.find((part) => part.kind === 'advance')?.amount);
  if (advance > 0) {
    const customer = await findCustomer(req, receipt.customer, session);
    if (money(customer.advance) < advance) {
      throw badRequest(
        `Rs ${advance.toLocaleString('en-US')} of this payment was kept as an advance and is already used. Cancel the sale or entry it was used on first.`
      );
    }
    customer.advance = money(customer.advance - advance);
    await customer.save({ session });
  }

  for (const part of receipt.allocations.filter((row) => row.kind !== 'advance')) {
    if (part.kind === 'opening') {
      await Customer.updateOne(
        withTenantFilter(req, { _id: receipt.customer }),
        { $inc: { openingBalance: part.amount } },
        { session }
      );
      await CustomerPayment.updateMany(
        withTenantFilter(req, { receipt: receipt._id }),
        { $set: { status: 'void', ...voidDetails(req) } },
        { session }
      );
    } else {
      // A sale or an account entry. Both keep their payments in the same way.
      const Model = part.kind === 'sale' ? Sale : AccountEntry;
      const record = await Model.findOne(withTenantFilter(req, { _id: part[part.kind] })).session(session);
      if (record.paymentType === 'cash') {
        throw badRequest('One of these sales was changed to Cash. Change it back to Credit, then cancel this payment.');
      }
      const payment = record.payments.find((row) => String(row.receipt) === String(receipt._id));
      record.voidedPayments.push({ ...payment.toObject(), ...voidDetails(req) });
      payment.deleteOne();
      record.amountPaid = money(record.amountPaid - part.amount);
      record.remainingAmount = money((record.sellingTotal ?? record.amount) - record.amountPaid);
      await record.save({ session });
    }
  }

  await voidCashEntries({ req, session, ids: [receipt.ledgerEntry] });
  receipt.set({ status: 'void', ...voidDetails(req) });
  await receipt.save({ session });
  await useAdvance({ organization: receipt.organization, customerId: receipt.customer, session });
  return receipt;
}

router.post('/:id/void', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const receipt = await withTransaction((session) => voidReceipt(req, session));
    await logActivity(req, 'RECEIPT_VOID', 'Receipt', receipt._id, {
      customerName: receipt.customerName,
      amount: receipt.amount,
    });
    res.json({ message: 'Payment cancelled', receipt });
  } catch (error) {
    next(error);
  }
});

export default router;
