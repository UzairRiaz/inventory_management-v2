import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { AccountEntry } from '../models/AccountEntry.js';
import { Customer } from '../models/Customer.js';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { Receipt } from '../models/Receipt.js';
import { Sale } from '../models/Sale.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted, NOT_DELETED, refuseDeleted } from '../utils/deleted.js';
import { customerBalances, useAdvance } from '../utils/dues.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, money, nonNegativeNumber, positiveNumber } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

const PAYMENT_LABELS = {
  sale_payment: 'Sale payment',
  opening_balance_payment: 'Opening balance payment',
  entry_payment: 'Account entry payment',
};

/**
 * The account as a running balance, oldest first. A payment that covered several
 * sales is one line. The last balance is what the customer owes now, or their advance
 * when it is negative. An advance counts when it was received, not when it was used.
 */
function buildStatement({ openingBalance, sales, entries, payments, advances }) {
  const openingPaid = payments
    .filter((payment) => payment.type === 'opening_balance_payment')
    .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

  const entryRows = entries.map((entry) => ({
    kind: 'entry',
    id: entry._id,
    type: entry.type,
    date: entry.entryDate,
    description: entry.description,
    addedBy: entry.addedBy,
    method: entry.method,
    due: money(entry.remainingAmount),
    charge: entry.type === 'debit' ? money(entry.amount) : 0,
    paid: entry.type === 'credit' ? money(entry.amount) : 0,
  }));

  const rows = sales.map((sale) => {
    const recorded = (sale.payments || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    // Some old edits changed the amount paid without adding a payment.
    const paid = money(sale.amountPaid - recorded);
    return { kind: 'sale', id: sale._id, date: sale.soldAt, charge: money(sale.sellingTotal), paid };
  });

  const paymentRows = new Map();
  for (const payment of [...payments.filter((row) => !row.fromAdvance), ...advances]) {
    const id = String(payment.receipt || payment.paymentId);
    const row = paymentRows.get(id) || {
      kind: 'payment',
      id,
      receipt: payment.receipt,
      sale: payment.saleId,
      type: payment.type,
      date: payment.paidAt,
      note: payment.note,
      receivedBy: payment.receivedBy,
      method: payment.method,
      charge: 0,
      paid: 0,
    };
    row.paid = money(row.paid + Number(payment.amount || 0));
    paymentRows.set(id, row);
  }

  const startingBalance = money(openingBalance + openingPaid);
  let balance = startingBalance;
  const order = { sale: 0, entry: 1, payment: 2 };
  // Money taken with a sale comes right after it, even when two sales have the same time.
  const timeOf = (value) => new Date(value).getTime();
  const soldAt = new Map(sales.map((sale) => [String(sale._id), timeOf(sale.soldAt)]));
  const groupOf = (row) => {
    if (row.kind === 'sale') return String(row.id);
    const withSale = !row.receipt && row.sale && soldAt.get(String(row.sale)) === timeOf(row.date);
    return withSale ? String(row.sale) : '~';
  };
  const lines = [...rows, ...entryRows, ...paymentRows.values()]
    .sort(
      (a, b) =>
        timeOf(a.date) - timeOf(b.date) || groupOf(a).localeCompare(groupOf(b)) || order[a.kind] - order[b.kind]
    )
    .map((row) => {
      balance = money(balance + row.charge - row.paid);
      return { ...row, balance };
    });
  return { startingBalance, lines, closingBalance: balance };
}

router.use(requireAuth);
router.use(requireTenant);

router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const customers = await Customer.find(withTenantFilter(req, NOT_DELETED)).sort({ createdAt: -1 });
    res.json(customers);
  } catch (error) {
    next(error);
  }
});

// GET /api/customers/balances — every customer with what they owe
router.get('/balances', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    res.json(await customerBalances(req.tenant.organizationId));
  } catch (error) {
    next(error);
  }
});

router.get('/payments', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const payments = await CustomerPayment.find(withTenantFilter(req, ACTIVE))
      .sort({ paidAt: -1 })
      .lean();

    const payload = payments.map((payment) => ({
      ...payment,
      paymentAmount: payment.amount,
      paymentDate: payment.paidAt,
      remainingOutstanding: payment.openingBalanceAfter,
    }));

    res.json(payload);
  } catch (error) {
    next(error);
  }
});

router.get('/:customerId/account', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { customerId } = req.params;

    const customer = await Customer.findOne({ _id: customerId, organization }).lean();
    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    const sales = await Sale.find(withTenantFilter(req, { customer: customerId, ...ACTIVE }))
      .populate('warehouse', 'name')
      .populate('customer', 'name email phone')
      .populate('items.item', 'name sku')
      .sort({ soldAt: -1 })
      .lean();

    const openingBalancePayments = await CustomerPayment.find({ organization, customer: customerId, ...ACTIVE })
      .sort({ paidAt: -1 })
      .lean();

    const entries = await AccountEntry.find({ organization, customer: customerId, ...ACTIVE }).lean();

    const advanceReceipts = await Receipt.find({ organization, customer: customerId, 'allocations.kind': 'advance', ...ACTIVE }).lean();
    const advances = advanceReceipts.map((receipt) => ({
      ...receipt,
      type: 'advance',
      receipt: receipt._id,
      paymentId: receipt._id,
      amount: receipt.allocations.find((part) => part.kind === 'advance').amount,
    }));

    const creditSalesOutstanding = sales
      .filter((sale) => sale.paymentType === 'credit')
      .reduce((sum, sale) => sum + Number(sale.remainingAmount || 0), 0);

    const openingBalance = Number(customer.openingBalance || 0);
    const entriesOutstanding = entries.reduce((sum, entry) => sum + Number(entry.remainingAmount || 0), 0);
    const totalOutstanding = openingBalance + creditSalesOutstanding + entriesOutstanding;

    const lastSaleDate = sales.length > 0 ? sales[0].soldAt : null;

    const salePayments = sales.flatMap((sale) =>
      (sale.payments || []).map((payment) => ({
        paymentId: payment._id,
        saleId: sale._id,
        type: 'sale_payment',
        customerName: sale.customerName,
        amount: payment.amount,
        paymentAmount: payment.amount,
        paidAt: payment.paidAt,
        paymentDate: payment.paidAt,
        note: payment.note,
        receivedBy: payment.receivedBy,
        receipt: payment.receipt,
        method: payment.method,
        fromAdvance: payment.fromAdvance,
        remainingAmount: sale.remainingAmount,
        paymentType: sale.paymentType,
      }))
    );

    const openingPayments = openingBalancePayments.map((payment) => ({
      paymentId: payment._id,
      customerId: customerId,
      type: 'opening_balance_payment',
      customerName: payment.customerName,
      amount: payment.amount,
      paymentAmount: payment.amount,
      paidAt: payment.paidAt,
      paymentDate: payment.paidAt,
      note: payment.note,
      receivedBy: payment.receivedBy,
      receipt: payment.receipt,
      method: payment.method,
      fromAdvance: payment.fromAdvance,
      remainingOutstanding: payment.openingBalanceAfter,
      openingBalanceBefore: payment.openingBalanceBefore,
      openingBalanceAfter: payment.openingBalanceAfter,
    }));

    const entryPayments = entries.flatMap((entry) =>
      entry.payments.map((payment) => ({
        ...payment,
        paymentId: payment._id,
        entryId: entry._id,
        type: 'entry_payment',
        customerName: entry.customerName,
        paymentAmount: payment.amount,
        paymentDate: payment.paidAt,
      }))
    );

    const payments = [...salePayments, ...openingPayments, ...entryPayments].sort(
      (a, b) => new Date(b.paidAt || b.paymentDate) - new Date(a.paidAt || a.paymentDate)
    );

    const timeline = [
      ...sales.map((sale) => ({
        kind: 'sale',
        date: sale.soldAt,
        id: sale._id,
        label: `Sale — ${Number(sale.sellingTotal || 0).toLocaleString()}`,
        sublabel: String(sale.paymentType || '').toUpperCase(),
        amount: sale.sellingTotal,
        remainingAmount: sale.remainingAmount,
        record: sale,
      })),
      ...payments.map((payment) => ({
        kind: 'payment',
        date: payment.paidAt || payment.paymentDate,
        id: payment.paymentId,
        label: PAYMENT_LABELS[payment.type],
        sublabel: payment.note || '',
        amount: payment.amount,
        record: payment,
      })),
    ].sort((a, b) => new Date(b.date) - new Date(a.date));

    res.json({
      customer: {
        _id: customer._id,
        name: customer.name,
        phone: customer.phone,
        email: customer.email,
        address: customer.address,
        openingBalance,
        isActive: customer.isActive,
        createdAt: customer.createdAt,
        deletedAt: customer.deletedAt,
        deletedBy: customer.deletedBy,
      },
      summary: {
        openingBalance,
        creditSalesOutstanding,
        entriesOutstanding,
        totalOutstanding,
        advance: money(customer.advance),
        balance: money(totalOutstanding - money(customer.advance)),
        totalSalesCount: sales.length,
        lastSaleDate,
        lifetimeSellingTotal: sales.reduce((sum, sale) => sum + Number(sale.sellingTotal || 0), 0),
        lifetimePaid: payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0),
      },
      sales,
      payments,
      timeline,
      statement: buildStatement({ openingBalance, sales, entries, payments, advances }),
    });
  } catch (error) {
    next(error);
  }
});

router.get('/:customerId', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const customer = await Customer.findOne(
      withTenantFilter(req, { _id: req.params.customerId })
    );

    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    res.json(customer);
  } catch (error) {
    next(error);
  }
});

// Staff can add a customer while selling, but only a manager can say they already owe money.
router.post('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    if (!String(req.body.name || '').trim()) throw badRequest('Enter the customer name');
    if (req.auth.role === 'staff' && Number(req.body.openingBalance || 0) !== 0) {
      throw forbidden('Only an admin or manager can set an opening balance');
    }

    const customer = await Customer.create({
      organization: new mongoose.Types.ObjectId(req.tenant.organizationId),
      name: req.body.name,
      phone: req.body.phone,
      email: req.body.email,
      address: req.body.address,
      openingBalance: money(nonNegativeNumber(req.body.openingBalance || 0, 'Opening balance')),
    });

    await logActivity(req, 'CUSTOMER_CREATE', 'Customer', customer._id, {
      name: customer.name,
    });

    res.status(201).json(customer);
  } catch (error) {
    next(error);
  }
});

router.put('/:customerId', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    await refuseDeleted(Customer, withTenantFilter(req, { _id: req.params.customerId }));
    const customer = await Customer.findOneAndUpdate(
      withTenantFilter(req, { _id: req.params.customerId }),
      {
        $set: {
          ...(req.body.name !== undefined && { name: req.body.name }),
          ...(req.body.phone !== undefined && { phone: req.body.phone }),
          ...(req.body.email !== undefined && { email: req.body.email }),
          ...(req.body.address !== undefined && { address: req.body.address }),
          ...(req.body.openingBalance !== undefined && {
            openingBalance: money(nonNegativeNumber(req.body.openingBalance, 'Opening balance')),
          }),
        },
      },
      { new: true, runValidators: true },
    );

    if (!customer) {
      return res.status(404).json({ message: 'Customer not found' });
    }

    if (customer.advance > 0 && customer.openingBalance > 0) {
      const { organization, _id: customerId } = customer;
      await withTransaction((session) => useAdvance({ organization, customerId, session }));
    }

    await logActivity(req, 'CUSTOMER_UPDATE', 'Customer', customer._id, { name: customer.name });

    res.json(customer);
  } catch (error) {
    next(error);
  }
});

async function receiveOpeningBalancePayment(req, session) {
  const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
  const amount = money(positiveNumber(req.body.amount, 'Payment amount'));
  const paidAt = dateOr(req.body.paidAt, new Date());

  const customer = await Customer.findOne({ _id: req.params.customerId, organization }).session(session);
  if (!customer) throw notFound('Customer not found');
  assertNotDeleted(customer);

  const openingBalanceBefore = money(customer.openingBalance);
  if (amount > openingBalanceBefore) {
    throw badRequest(`Payment is more than the opening balance of ${openingBalanceBefore}`);
  }

  const openingBalanceAfter = money(openingBalanceBefore - amount);
  customer.openingBalance = openingBalanceAfter;
  await customer.save({ session });

  const ledgerEntry = await addCashEntry({
    req,
    session,
    type: 'credit',
    category: 'customer payment',
    amount,
    entryDate: paidAt,
    description: `Opening balance payment from ${customer.name}`,
  });

  const [payment] = await CustomerPayment.create(
    [
      {
        organization,
        customer: customer._id,
        customerName: customer.name,
        amount,
        note: req.body.note,
        paidAt,
        receivedBy: actorName(req),
        method: readMethod(req),
        openingBalanceBefore,
        openingBalanceAfter,
        ledgerEntry,
        clientRequestId: readClientRequestId(req),
      },
    ],
    { session }
  );
  return payment;
}

router.post('/:customerId/payments', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { doc: payment, created } = await createOnce(CustomerPayment, organization, readClientRequestId(req), () =>
      withTransaction((session) => receiveOpeningBalancePayment(req, session))
    );

    if (created) {
      await logActivity(req, 'CUSTOMER_PAYMENT', 'Customer', payment.customer, {
        customerName: payment.customerName,
        amount: payment.amount,
        openingBalanceBefore: payment.openingBalanceBefore,
        openingBalanceAfter: payment.openingBalanceAfter,
      });
    }

    res.status(created ? 201 : 200).json(payment);
  } catch (error) {
    next(error);
  }
});

const handleVoidPayment = async (req, res, next) => {
  try {
    const { customerId, paymentId } = req.params;

    const { customer, payment } = await withTransaction(async (session) => {
      const payment = await CustomerPayment.findOne(
        withTenantFilter(req, { _id: paymentId, customer: customerId, ...ACTIVE })
      ).session(session);
      if (!payment) throw notFound('Payment not found');
      if (payment.receipt) {
        throw badRequest('This is part of a larger customer payment. Cancel the whole payment instead.');
      }

      if (payment.fromAdvance) throw badRequest('This was paid from the customer\'s advance, so there is no money to give back.');

      const customer = await Customer.findOne(withTenantFilter(req, { _id: customerId })).session(session);
      if (!customer) throw notFound('Customer not found');

      customer.openingBalance = money(customer.openingBalance + payment.amount);
      await customer.save({ session });
      await voidCashEntries({ req, session, ids: [payment.ledgerEntry] });
      payment.set({ status: 'void', ...voidDetails(req) });
      await payment.save({ session });
      await useAdvance({ organization: customer.organization, customerId: customer._id, session });
      return { customer: await Customer.findById(customer._id).session(session), payment };
    });

    await logActivity(req, 'CUSTOMER_PAYMENT_VOID', 'Customer', customer._id, {
      amount: payment.amount,
      openingBalance: customer.openingBalance,
    });

    res.json({
      message: 'Payment cancelled',
      customer: { _id: customer._id, openingBalance: customer.openingBalance },
    });
  } catch (error) {
    next(error);
  }
};

// DELETE is kept for earlier versions of the web app. Both void the payment.
router.post('/:customerId/payments/:paymentId/void', requireRoles('admin', 'manager'), handleVoidPayment);
router.delete('/:customerId/payments/:paymentId', requireRoles('admin', 'manager'), handleVoidPayment);

export default router;
