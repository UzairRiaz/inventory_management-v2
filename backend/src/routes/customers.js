import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { Customer } from '../models/Customer.js';
import { CustomerPayment } from '../models/CustomerPayment.js';
import { Sale } from '../models/Sale.js';
import { logActivity } from '../utils/activity.js';
import { customerBalances } from '../utils/dues.js';
import { badRequest, forbidden, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, money, nonNegativeNumber, positiveNumber } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

/**
 * The account as a running balance, oldest first. A payment that covered several
 * sales is one line. The last balance is what the customer owes now.
 */
function buildStatement({ openingBalance, sales, payments }) {
  const openingPaid = payments
    .filter((payment) => payment.type === 'opening_balance_payment')
    .reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

  const rows = sales.map((sale) => {
    const recorded = (sale.payments || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    // Some old edits changed the amount paid without adding a payment.
    const paid = money(sale.amountPaid - recorded);
    return { kind: 'sale', id: sale._id, date: sale.soldAt, charge: money(sale.sellingTotal), paid };
  });

  const paymentRows = new Map();
  for (const payment of payments) {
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
      charge: 0,
      paid: 0,
    };
    row.paid = money(row.paid + Number(payment.amount || 0));
    paymentRows.set(id, row);
  }

  const startingBalance = money(openingBalance + openingPaid);
  let balance = startingBalance;
  const order = { sale: 0, payment: 1 };
  const lines = [...rows, ...paymentRows.values()]
    .sort((a, b) => new Date(a.date) - new Date(b.date) || order[a.kind] - order[b.kind])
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
    const customers = await Customer.find(withTenantFilter(req)).sort({ createdAt: -1 });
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

    const creditSalesOutstanding = sales
      .filter((sale) => sale.paymentType === 'credit')
      .reduce((sum, sale) => sum + Number(sale.remainingAmount || 0), 0);

    const openingBalance = Number(customer.openingBalance || 0);
    const totalOutstanding = openingBalance + creditSalesOutstanding;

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
      remainingOutstanding: payment.openingBalanceAfter,
      openingBalanceBefore: payment.openingBalanceBefore,
      openingBalanceAfter: payment.openingBalanceAfter,
    }));

    const payments = [...salePayments, ...openingPayments].sort(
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
        label: payment.type === 'opening_balance_payment' ? 'Opening balance payment' : 'Sale payment',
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
      },
      summary: {
        openingBalance,
        creditSalesOutstanding,
        totalOutstanding,
        totalSalesCount: sales.length,
        lastSaleDate,
        lifetimeSellingTotal: sales.reduce((sum, sale) => sum + Number(sale.sellingTotal || 0), 0),
        lifetimePaid: payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0),
      },
      sales,
      payments,
      timeline,
      statement: buildStatement({ openingBalance, sales, payments }),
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

      const customer = await Customer.findOne(withTenantFilter(req, { _id: customerId })).session(session);
      if (!customer) throw notFound('Customer not found');

      customer.openingBalance = money(customer.openingBalance + payment.amount);
      await customer.save({ session });
      await voidCashEntries({ req, session, ids: [payment.ledgerEntry] });
      payment.set({ status: 'void', ...voidDetails(req) });
      await payment.save({ session });
      return { customer, payment };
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
