import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { Customer } from '../models/Customer.js';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { Receipt } from '../models/Receipt.js';
import { Sale } from '../models/Sale.js';
import { logActivity } from '../utils/activity.js';
import { applyChosenSplit, loadDues, splitOldestFirst } from '../utils/dues.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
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

function checkAgainstTotal(amount, total, customer) {
  if (total <= 0) throw badRequest(`${customer.name} does not owe anything`);
  if (amount > total) throw badRequest(`${customer.name} owes ${total}. The payment cannot be more than that.`);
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
      {
        $project: {
          customer: 1,
          customerName: 1,
          receipt: '$payments.receipt',
          payment: '$payments._id',
          paidAt: '$payments.paidAt',
          amount: '$payments.amount',
          note: '$payments.note',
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
            { $match: scope },
            {
              $project: {
                customer: 1,
                customerName: 1,
                receipt: 1,
                payment: '$_id',
                paidAt: 1,
                amount: 1,
                note: 1,
                receivedBy: 1,
                kind: 'opening',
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
          receivedBy: { $first: '$receivedBy' },
          amount: { $sum: '$amount' },
          atSale: { $max: '$atSale' },
          parts: { $push: { kind: '$kind', sale: '$sale', payment: '$payment', amount: '$amount' } },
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

// POST /api/receipts/preview {customerId, amount?} — what is owed, and the oldest-first split
router.post('/preview', async (req, res, next) => {
  try {
    const customer = await findCustomer(req, req.body.customerId);
    const { dues, total } = await loadDues(customer);
    const hasAmount = req.body.amount !== undefined && req.body.amount !== null && req.body.amount !== '';
    const amount = hasAmount ? money(positiveNumber(req.body.amount, 'Amount received')) : 0;
    if (hasAmount) checkAgainstTotal(amount, total, customer);

    res.json({
      customer: { _id: customer._id, name: customer.name, phone: customer.phone },
      total,
      amount,
      balanceAfter: money(total - amount),
      split: splitOldestFirst(amount, dues),
    });
  } catch (error) {
    next(error);
  }
});

async function createReceipt(req, session) {
  const customer = await findCustomer(req, req.body.customerId, session);
  const amount = money(positiveNumber(req.body.amount, 'Amount received'));
  const paidAt = dateOr(req.body.paidAt, new Date());
  const { note, allocations } = req.body;

  const { dues, total, sales } = await loadDues(customer, session);
  checkAgainstTotal(amount, total, customer);
  const split = Array.isArray(allocations)
    ? applyChosenSplit(amount, dues, allocations)
    : splitOldestFirst(amount, dues);
  const parts = split.filter((row) => row.applied > 0);

  const receipt = new Receipt({
    organization: customer.organization,
    customer: customer._id,
    customerName: customer.name,
    amount,
    paidAt,
    note,
    receivedBy: actorName(req),
    allocations: parts.map(({ kind, sale, applied }) => ({ kind, sale, amount: applied })),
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

  const shared = { paidAt, note, receivedBy: receipt.receivedBy, ledgerEntry, receipt: receipt._id };
  for (const part of parts) {
    if (part.kind === 'opening') {
      const openingBalanceBefore = money(customer.openingBalance);
      const openingBalanceAfter = money(openingBalanceBefore - part.applied);
      customer.openingBalance = openingBalanceAfter;
      await customer.save({ session });
      await CustomerPayment.create(
        [
          {
            organization: customer.organization,
            customer: customer._id,
            customerName: customer.name,
            amount: part.applied,
            openingBalanceBefore,
            openingBalanceAfter,
            ...shared,
          },
        ],
        { session }
      );
    } else {
      const sale = sales.find((row) => String(row._id) === part.sale);
      sale.payments.push({ amount: part.applied, ...shared });
      sale.amountPaid = money(sale.amountPaid + part.applied);
      sale.remainingAmount = money(sale.remainingAmount - part.applied);
      await sale.save({ session });
    }
  }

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
    res.status(created ? 201 : 200).json({ ...receipt.toObject(), balanceAfter: total });
  } catch (error) {
    next(error);
  }
});

async function voidReceipt(req, session) {
  const receipt = await Receipt.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
  if (!receipt) throw notFound('Payment not found');
  if (receipt.status === 'void') throw badRequest('This payment has already been cancelled');

  for (const part of receipt.allocations) {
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
      const sale = await Sale.findOne(withTenantFilter(req, { _id: part.sale })).session(session);
      if (sale.paymentType === 'cash') {
        throw badRequest('One of these sales was changed to Cash. Change it back to Credit, then cancel this payment.');
      }
      const payment = sale.payments.find((row) => String(row.receipt) === String(receipt._id));
      sale.voidedPayments.push({ ...payment.toObject(), ...voidDetails(req) });
      payment.deleteOne();
      sale.amountPaid = money(sale.amountPaid - part.amount);
      sale.remainingAmount = money(sale.sellingTotal - sale.amountPaid);
      await sale.save({ session });
    }
  }

  await voidCashEntries({ req, session, ids: [receipt.ledgerEntry] });
  receipt.set({ status: 'void', ...voidDetails(req) });
  return receipt.save({ session });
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
