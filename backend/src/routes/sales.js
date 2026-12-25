import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { Sale } from '../models/Sale.js';
import { Item } from '../models/Item.js';
import { Warehouse } from '../models/Warehouse.js';
import { Customer } from '../models/Customer.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { logActivity } from '../utils/activity.js';
import { badRequest, notFound } from '../utils/errors.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { changeStock } from '../utils/stock.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, dateRange, money, nonNegativeNumber, positiveNumber } from '../utils/values.js';

const router = Router();

const FULL_PAYMENT_NOTE = 'Full payment at sale';
const recorder = (req) => req.auth.name || req.auth.email;

function readPaymentType(value) {
  if (!['cash', 'credit'].includes(value)) throw badRequest('Payment type must be cash or credit');
  return value;
}

/** Quantity per item, so a sale with the same item on two lines is handled once. */
function quantityByItem(lines) {
  const totals = new Map();
  for (const line of lines) {
    const key = String(line.item);
    totals.set(key, (totals.get(key) || 0) + Number(line.quantity || 0));
  }
  return totals;
}

/**
 * Prices the requested lines. `previousLines` are the lines already on the sale:
 * they keep the cost they were sold at, so editing an old sale never rewrites its profit.
 */
async function buildSaleLines({ organization, items, previousLines = [], session }) {
  if (!Array.isArray(items) || items.length === 0) throw badRequest('Add at least one item to the sale');

  const previous = new Map(previousLines.map((line) => [String(line.item), line]));
  const names = new Map();
  const lines = [];

  for (const line of items) {
    const quantity = Number(line.quantity || 0);
    if (!line.itemId || !(quantity > 0)) throw badRequest('Each sale line needs an item and a quantity above 0');

    const item = await Item.findOne({ _id: line.itemId, organization }).session(session);
    if (!item) throw notFound('One of the items was not found');
    names.set(String(item._id), item.name);

    const before = previous.get(String(item._id));
    const unitManufacturingPrice = nonNegativeNumber(
      line.unitManufacturingPrice ?? before?.unitManufacturingPrice ?? item.manufacturingPrice,
      'Cost price'
    );
    const unitSellingPrice = nonNegativeNumber(
      line.unitSellingPrice ?? before?.unitSellingPrice ?? item.sellingPrice,
      'Selling price'
    );
    const lineManufacturingTotal = money(unitManufacturingPrice * quantity);
    const lineSellingTotal = money(unitSellingPrice * quantity);

    lines.push({
      item: item._id,
      quantity,
      unitManufacturingPrice,
      unitSellingPrice,
      lineManufacturingTotal,
      lineSellingTotal,
      lineProfit: money(lineSellingTotal - lineManufacturingTotal),
    });
  }

  const manufacturingTotal = money(lines.reduce((sum, line) => sum + line.lineManufacturingTotal, 0));
  const sellingTotal = money(lines.reduce((sum, line) => sum + line.lineSellingTotal, 0));
  return { lines, names, manufacturingTotal, sellingTotal, profit: money(sellingTotal - manufacturingTotal) };
}

async function addLedgerCredit({ req, sale, amount, date, description, session }) {
  const [entry] = await LedgerEntry.create(
    [
      {
        organization: sale.organization,
        createdBy: new mongoose.Types.ObjectId(req.auth.sub),
        entryDate: date,
        description,
        amount,
        type: 'credit',
        linkedSale: sale._id,
      },
    ],
    { session }
  );
  return entry._id;
}

const totalPaid = (sale) => money(sale.payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));

async function removePayment(sale, payment, session) {
  if (payment.ledgerEntry) {
    await LedgerEntry.deleteOne({ _id: payment.ledgerEntry, organization: sale.organization }).session(session);
  }
  payment.deleteOne();
}

/** Brings payments, balance and ledger back in line after a sale was edited. */
async function settleEditedSale({ req, sale, previousType, previousSoldAt, session }) {
  const atSale = sale.payments.find((payment) => payment.note === FULL_PAYMENT_NOTE);

  if (sale.paymentType === 'credit') {
    // Switching to credit means the money was not received after all.
    if (previousType === 'cash' && atSale) await removePayment(sale, atSale, session);

    const paid = totalPaid(sale);
    if (paid > sale.sellingTotal) {
      throw badRequest(`This customer has already paid ${paid}. The sale total cannot be lower than that.`);
    }
    sale.amountPaid = paid;
    sale.remainingAmount = money(sale.sellingTotal - paid);
    return;
  }

  const description = `Cash sale received from ${sale.customerName}`;
  const difference = money(sale.sellingTotal - totalPaid(sale));

  if (atSale) {
    const amount = money(atSale.amount + difference);
    if (amount < 0) throw badRequest('The sale total cannot be lower than the payments already received');
    const paidWithSale = previousSoldAt && atSale.paidAt?.getTime() === previousSoldAt.getTime();
    atSale.amount = amount;
    if (paidWithSale) atSale.paidAt = sale.soldAt;
    if (atSale.ledgerEntry) {
      await LedgerEntry.updateOne(
        { _id: atSale.ledgerEntry, organization: sale.organization },
        { $set: { amount, entryDate: atSale.paidAt, description } },
        { session }
      );
    }
  } else if (difference > 0) {
    // A credit sale changed to cash: whatever was still owed has now been paid.
    const paidAt = new Date();
    const ledgerEntry = await addLedgerCredit({ req, sale, amount: difference, date: paidAt, description, session });
    sale.payments.push({ amount: difference, paidAt, note: FULL_PAYMENT_NOTE, receivedBy: recorder(req), ledgerEntry });
  } else if (difference < 0) {
    throw badRequest('The sale total cannot be lower than the payments already received');
  }

  sale.amountPaid = sale.sellingTotal;
  sale.remainingAmount = 0;
}

router.use(requireAuth);
router.use(requireTenant);

router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const soldAt = dateRange(req.query);

    const sales = await Sale.find(withTenantFilter(req, soldAt ? { soldAt } : {}))
      .populate('warehouse', 'name')
      .populate('customer', 'name email phone')
      .populate('items.item', 'name sku')
      .sort({ soldAt: -1 });

    res.json(sales);
  } catch (error) {
    next(error);
  }
});

async function createSale(req, session) {
  const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
  const { warehouseId, customerId, customerName, items, soldAt, amountPaid } = req.body;
  const paymentType = readPaymentType(req.body.paymentType ?? 'cash');

  const warehouse = await Warehouse.findOne({ _id: warehouseId, organization }).session(session);
  if (!warehouse) throw notFound('Warehouse not found');

  let customer = null;
  if (customerId) {
    customer = await Customer.findOne({ _id: customerId, organization }).session(session);
    if (!customer) throw notFound('Customer not found');
  }

  const { lines, names, manufacturingTotal, sellingTotal, profit } = await buildSaleLines({
    organization,
    items,
    session,
  });

  for (const [item, quantity] of quantityByItem(lines)) {
    await changeStock({ organization, warehouse: warehouse._id, item, itemName: names.get(item), delta: -quantity, session });
  }

  const paid = paymentType === 'cash' ? sellingTotal : money(nonNegativeNumber(amountPaid ?? 0, 'Amount paid'));
  if (paid > sellingTotal) throw badRequest('Amount paid cannot be more than the sale total');

  const date = dateOr(soldAt, new Date());
  const sale = new Sale({
    organization,
    warehouse: warehouse._id,
    customer: customer?._id,
    customerName: customer?.name || customerName,
    soldAt: date,
    items: lines,
    paymentType,
    amountPaid: paid,
    remainingAmount: money(sellingTotal - paid),
    payments: [],
    manufacturingTotal,
    sellingTotal,
    profit,
    clientRequestId: readClientRequestId(req),
  });

  if (paid > 0) {
    const ledgerEntry =
      paymentType === 'cash'
        ? await addLedgerCredit({
            req,
            sale,
            amount: paid,
            date,
            description: `Cash sale received from ${sale.customerName}`,
            session,
          })
        : undefined;
    sale.payments.push({
      amount: paid,
      paidAt: date,
      note: paymentType === 'cash' ? FULL_PAYMENT_NOTE : 'Initial partial payment',
      receivedBy: recorder(req),
      ledgerEntry,
    });
  }

  return sale.save({ session });
}

router.post('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    if (!req.body.warehouseId) throw badRequest('Select a warehouse');
    if (!req.body.customerId && !String(req.body.customerName || '').trim()) {
      throw badRequest('Select a customer or enter a customer name');
    }

    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { doc: sale, created } = await createOnce(Sale, organization, readClientRequestId(req), () =>
      withTransaction((session) => createSale(req, session))
    );

    if (created) {
      await logActivity(req, 'SALE_CREATE', 'Sale', sale._id, {
        customerName: sale.customerName,
        sellingTotal: sale.sellingTotal,
        manufacturingTotal: sale.manufacturingTotal,
        profit: sale.profit,
        paymentType: sale.paymentType,
        amountPaid: sale.amountPaid,
        remainingAmount: sale.remainingAmount,
      });
    }

    res.status(created ? 201 : 200).json(sale);
  } catch (error) {
    next(error);
  }
});

router.get('/profit/summary', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const match = withTenantFilter(req);

    const soldAt = dateRange(req.query);
    if (soldAt) match.soldAt = soldAt;

    const summary = await Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          manufacturingTotal: { $sum: '$manufacturingTotal' },
          sellingTotal: { $sum: '$sellingTotal' },
          profit: { $sum: '$profit' },
          totalSales: { $sum: 1 },
        },
      },
    ]);

    const data = summary[0] || {
      manufacturingTotal: 0,
      sellingTotal: 0,
      profit: 0,
      totalSales: 0,
    };

    res.json(data);
  } catch (error) {
    next(error);
  }
});

router.get('/credits/outstanding', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const outstandingSales = await Sale.find(
      withTenantFilter(req, {
        paymentType: 'credit',
        remainingAmount: { $gt: 0 },
      })
    )
      .populate('warehouse', 'name')
      .populate('customer', 'name email phone')
      .populate('items.item', 'name sku')
      .sort({ soldAt: -1 });

    res.json(outstandingSales);
  } catch (error) {
    next(error);
  }
});

router.get('/credits/outstanding-by-customer', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const match = withTenantFilter(req, {
      paymentType: 'credit',
      remainingAmount: { $gt: 0 },
    });

    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const customers = await Customer.find({ organization }).select('name openingBalance').lean();

    const summary = await Sale.aggregate([
      { $match: match },
      {
        $group: {
          // One row per saved customer, even if they were renamed. Sales without a
          // customer record are grouped by the name typed at the time.
          _id: {
            customer: '$customer',
            customerName: { $cond: [{ $ifNull: ['$customer', false] }, null, '$customerName'] },
          },
          lastCustomerName: { $last: '$customerName' },
          totalOutstanding: { $sum: '$remainingAmount' },
          totalSales: { $sum: 1 },
          lastSaleDate: { $max: '$soldAt' },
        },
      },
      {
        $lookup: {
          from: 'customers',
          localField: '_id.customer',
          foreignField: '_id',
          as: 'customerInfo',
        },
      },
      {
        $addFields: {
          customerName: {
            $ifNull: [{ $arrayElemAt: ['$customerInfo.name', 0] }, '$lastCustomerName'],
          },
          openingBalance: {
            $ifNull: [{ $arrayElemAt: ['$customerInfo.openingBalance', 0] }, 0],
          },
        },
      },
      {
        $project: {
          customerId: '$_id.customer',
          customerName: 1,
          totalOutstanding: 1,
          openingBalance: 1,
          totalSales: 1,
          lastSaleDate: 1,
          // totalRemaining from sale + totalOutstanding from User opening balance
          totalRemaining: { $sum: ['$totalOutstanding', { $ifNull: ['$openingBalance', 0] }] },
        },
      },
    ]);

    const getKey = (row) => (row.customerId ? `id:${row.customerId}` : `name:${row.customerName || 'unknown'}`);

    const summaryByCustomer = new Map(summary.map((row) => [getKey(row), row]));

    const merged = summary.map((row) => {
      const openingBalance = Number(row.openingBalance || 0);
      return {
        ...row,
        totalOutstanding: Number(row.totalOutstanding || 0) + openingBalance,
      };
    });

    for (const customer of customers) {
      const key = `id:${customer._id}`;
      if (!summaryByCustomer.has(key) && Number(customer.openingBalance || 0) > 0) {
        merged.push({
          customerId: customer._id,
          customerName: customer.name,
          openingBalance: Number(customer.openingBalance || 0),
          totalOutstanding: Number(customer.openingBalance || 0),
          totalRemaining: Number(customer.openingBalance || 0),
          totalSales: 0,
          lastSaleDate: null,
        });
      }
    }

    const withOutstanding = merged.filter((row) => Number(row.totalOutstanding || 0) > 0);

    withOutstanding.sort((a, b) => Number(b.totalOutstanding || 0) - Number(a.totalOutstanding || 0));

    res.json(withOutstanding);
  } catch (error) {
    next(error);
  }
});

router.get('/payments', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const sales = await Sale.find(
      withTenantFilter(req, {
        'payments.0': { $exists: true },
      })
    ).sort({ soldAt: -1 });

    const paymentRecords = sales.flatMap((sale) =>
      (sale.payments || []).map((payment) => ({
        paymentId: payment._id,
        saleId: sale._id,
        customerName: sale.customerName,
        soldAt: sale.soldAt,
        paymentType: sale.paymentType,
        paymentAmount: payment.amount,
        paymentDate: payment.paidAt,
        receivedBy: payment.receivedBy,
        note: payment.note,
        remainingAmount: sale.remainingAmount,
      }))
    );

    res.json(paymentRecords.sort((a, b) => new Date(b.paymentDate) - new Date(a.paymentDate)));
  } catch (error) {
    next(error);
  }
});

router.get('/by-customer', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const { customerId, customerName } = req.query;

    if (!customerId && !customerName) {
      return res.status(400).json({ message: 'customerId or customerName is required' });
    }

    const filter = withTenantFilter(req, {});

    if (customerId) {
      filter.customer = customerId;
    } else {
      filter.customerName = customerName;
    }

    const sales = await Sale.find(filter)
      .populate('warehouse', 'name')
      .populate('customer', 'name email phone')
      .populate('items.item', 'name sku')
      .sort({ soldAt: -1 });

    res.json(sales);
  } catch (error) {
    next(error);
  }
});

router.post('/:id/payments', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const amount = money(positiveNumber(req.body.amount, 'Payment amount'));
    const paidAt = dateOr(req.body.paidAt, new Date());
    const clientRequestId = readClientRequestId(req);

    const { sale, created } = await withTransaction(async (session) => {
      const sale = await Sale.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
      if (!sale) throw notFound('Sale not found');
      if (clientRequestId && sale.payments.some((payment) => payment.clientRequestId === clientRequestId)) {
        return { sale, created: false };
      }
      if (sale.paymentType !== 'credit') throw badRequest('This sale is already paid in full');
      if (amount > money(sale.remainingAmount)) {
        throw badRequest(`Payment is more than the remaining amount of ${money(sale.remainingAmount)}`);
      }

      const ledgerEntry = await addLedgerCredit({
        req,
        sale,
        amount,
        date: paidAt,
        description: `Payment received from ${sale.customerName}`,
        session,
      });
      sale.payments.push({ amount, paidAt, note: req.body.note, receivedBy: recorder(req), ledgerEntry, clientRequestId });
      sale.amountPaid = money(sale.amountPaid + amount);
      sale.remainingAmount = money(sale.remainingAmount - amount);
      await sale.save({ session });
      return { sale, created: true };
    });

    if (created) {
      await logActivity(req, 'SALE_PAYMENT_RECEIVED', 'Sale', sale._id, {
        incomingAmount: amount,
        remainingAmount: sale.remainingAmount,
      });
    }

    res.json(sale);
  } catch (error) {
    next(error);
  }
});

async function updateSale(req, session) {
  const sale = await Sale.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
  if (!sale) throw notFound('Sale not found');

  const { organization } = sale;
  const { customerId, customerName, paymentType, soldAt, items } = req.body;
  const previousType = sale.paymentType;
  const previousSoldAt = sale.soldAt;

  sale.soldAt = dateOr(soldAt, sale.soldAt);
  if (paymentType !== undefined) sale.paymentType = readPaymentType(paymentType);

  if (customerId) {
    const customer = await Customer.findOne({ _id: customerId, organization }).session(session);
    if (!customer) throw notFound('Customer not found');
    sale.customer = customer._id;
    sale.customerName = customer.name;
  } else if (customerName !== undefined) {
    sale.customer = undefined;
    sale.customerName = customerName;
  }

  if (items !== undefined) {
    const { lines, names, ...totals } = await buildSaleLines({
      organization,
      items,
      previousLines: sale.items,
      session,
    });

    // Only the difference moves, so unchanged lines never fail a stock check.
    const before = quantityByItem(sale.items);
    const after = quantityByItem(lines);
    for (const item of new Set([...before.keys(), ...after.keys()])) {
      const delta = (before.get(item) || 0) - (after.get(item) || 0);
      await changeStock({ organization, warehouse: sale.warehouse, item, itemName: names.get(item), delta, session });
    }

    sale.items = lines;
    sale.set(totals);
  }

  await settleEditedSale({ req, sale, previousType, previousSoldAt, session });
  return sale.save({ session });
}

router.put('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const sale = await withTransaction((session) => updateSale(req, session));

    await logActivity(req, 'SALE_UPDATE', 'Sale', sale._id, {
      customerName: sale.customerName,
      sellingTotal: sale.sellingTotal,
      paymentType: sale.paymentType,
    });

    const updated = await Sale.findById(sale._id)
      .populate('warehouse', 'name')
      .populate('customer', 'name email phone')
      .populate('items.item', 'name sku');

    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const sale = await withTransaction(async (session) => {
      const sale = await Sale.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
      if (!sale) throw notFound('Sale not found');

      for (const [item, quantity] of quantityByItem(sale.items)) {
        await changeStock({ organization: sale.organization, warehouse: sale.warehouse, item, delta: quantity, session });
      }

      const ledgerEntries = sale.payments.map((payment) => payment.ledgerEntry).filter(Boolean);
      await LedgerEntry.deleteMany({ _id: { $in: ledgerEntries }, organization: sale.organization }).session(session);
      await Sale.deleteOne({ _id: sale._id }).session(session);
      return sale;
    });

    await logActivity(req, 'SALE_DELETE', 'Sale', sale._id, { deletedSale: sale.toObject({ flattenObjectIds: true }) });

    res.json({ message: 'Sale deleted' });
  } catch (error) {
    next(error);
  }
});

router.delete('/:saleId/payments/:paymentId', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const { sale, amount } = await withTransaction(async (session) => {
      const sale = await Sale.findOne(withTenantFilter(req, { _id: req.params.saleId })).session(session);
      if (!sale) throw notFound('Sale not found');

      const payment = sale.payments.id(req.params.paymentId);
      if (!payment) throw notFound('Payment not found');
      if (sale.paymentType === 'cash') {
        throw badRequest('This was a cash sale. If the money was not received, edit the sale and change it to Credit.');
      }

      const amount = Number(payment.amount || 0);
      await removePayment(sale, payment, session);
      sale.amountPaid = totalPaid(sale);
      sale.remainingAmount = money(sale.sellingTotal - sale.amountPaid);
      await sale.save({ session });
      return { sale, amount };
    });

    await logActivity(req, 'SALE_PAYMENT_DELETE', 'Sale', sale._id, {
      amount,
      remainingAmount: sale.remainingAmount,
    });

    res.json({ message: 'Payment deleted', sale });
  } catch (error) {
    next(error);
  }
});

export default router;
