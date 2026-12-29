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
import { assertNotDeleted } from '../utils/deleted.js';
import { advanceUsedOn, returnAdvance, useAdvance } from '../utils/dues.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { containsText, sendList } from '../utils/paging.js';
import { changeStock } from '../utils/stock.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, dateRange, money, nonNegativeNumber, positiveNumber, roundQuantity } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

const FULL_PAYMENT_NOTE = 'Full payment at sale';

function readPaymentType(value) {
  if (!['cash', 'credit'].includes(value)) throw badRequest('Payment type must be cash or credit');
  return value;
}

/**
 * What a sale takes from stock: the quantity per item, so an item on two lines is handled
 * once. Services are left out, because they have no stock to take or give back.
 */
async function stockByItem(lines, session) {
  const services = await Item.find({ _id: { $in: lines.map((line) => line.item) }, itemType: 'service' })
    .select('_id')
    .session(session)
    .lean();
  const isService = new Set(services.map((item) => String(item._id)));
  const totals = new Map();
  for (const line of lines) {
    const key = String(line.item);
    if (isService.has(key)) continue;
    totals.set(key, (totals.get(key) || 0) + Number(line.quantity || 0));
  }
  return totals;
}

/** The warehouse goods are sold from. */
async function findWarehouse({ organization, warehouseId, session }) {
  if (!warehouseId) throw badRequest('Select a warehouse');
  const warehouse = await Warehouse.findOne({ _id: warehouseId, organization }).session(session);
  if (!warehouse) throw notFound('Warehouse not found');
  assertNotDeleted(warehouse);
  return warehouse._id;
}

/**
 * Prices the requested lines. `previousLines` are the lines already on the sale:
 * they keep the cost they were sold at, so editing an old sale never rewrites its profit.
 * The discount comes off the total, and so off the profit too.
 */
async function buildSaleLines({ organization, items, previousLines = [], discount = 0, session }) {
  if (!Array.isArray(items) || items.length === 0) throw badRequest('Add at least one item to the sale');

  const previous = new Map(previousLines.map((line) => [String(line.item), line]));
  const names = new Map();
  const lines = [];

  for (const line of items) {
    const quantity = roundQuantity(line.quantity);
    if (!line.itemId || !(quantity > 0)) throw badRequest('Each sale line needs an item and a quantity above 0');

    const item = await Item.findOne({ _id: line.itemId, organization }).session(session);
    if (!item) throw notFound('One of the items was not found');
    names.set(String(item._id), item.name);

    const before = previous.get(String(item._id));
    // An old sale can still be edited after one of its items was deleted.
    if (!before) assertNotDeleted(item);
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
  const beforeDiscount = money(lines.reduce((sum, line) => sum + line.lineSellingTotal, 0));
  const taken = money(nonNegativeNumber(discount || 0, 'Discount'));
  if (taken > beforeDiscount) throw badRequest('The discount cannot be more than the bill');
  const sellingTotal = money(beforeDiscount - taken);
  return { lines, names, discount: taken, manufacturingTotal, sellingTotal, profit: money(sellingTotal - manufacturingTotal) };
}

const totalPaid = (sale) => money(sale.payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));

/** Moves a payment out of the sale's payments and voids its cash book entry. */
async function voidPayment({ req, sale, payment, session }) {
  sale.voidedPayments.push({ ...payment.toObject(), ...voidDetails(req) });
  payment.deleteOne();
  await voidCashEntries({ req, session, ids: [payment.ledgerEntry] });
}

/** Brings payments, balance and ledger back in line after a sale was edited. */
async function settleEditedSale({ req, sale, previousType, previousSoldAt, session }) {
  const atSale = sale.payments.find((payment) => payment.note === FULL_PAYMENT_NOTE && !payment.receipt);

  if (sale.paymentType === 'credit') {
    // Switching to credit means the money was not received after all.
    if (previousType === 'cash' && atSale) await voidPayment({ req, sale, payment: atSale, session });

    // A smaller bill gives back what it took from the advance, before anything else.
    const backToAdvance = money(Math.min(advanceUsedOn(sale), Math.max(0, totalPaid(sale) - sale.sellingTotal)));
    if (backToAdvance > 0) {
      let left = backToAdvance;
      for (const payment of sale.payments.filter((row) => row.fromAdvance)) {
        const part = money(Math.min(left, payment.amount));
        left = money(left - part);
        if (part === payment.amount) payment.deleteOne();
        else payment.amount = money(payment.amount - part);
      }
      await returnAdvance({ sale, amount: backToAdvance, session });
    }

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
    if (req.body.method) atSale.method = readMethod(req);
    if (atSale.ledgerEntry) {
      await LedgerEntry.updateOne(
        { _id: atSale.ledgerEntry, organization: sale.organization },
        { $set: { amount, entryDate: atSale.paidAt, description, ...(req.body.method && { method: atSale.method }) } },
        { session }
      );
    }
  } else if (difference > 0) {
    // A credit sale changed to cash: whatever was still owed has now been paid.
    const paidAt = new Date();
    const ledgerEntry = await addCashEntry({
      req,
      session,
      type: 'credit',
      category: 'sale',
      amount: difference,
      entryDate: paidAt,
      description,
      linkedSale: sale._id,
    });
    sale.payments.push({ amount: difference, paidAt, note: FULL_PAYMENT_NOTE, method: readMethod(req), receivedBy: actorName(req), ledgerEntry });
  } else if (difference < 0) {
    throw badRequest('The sale total cannot be lower than the payments already received');
  }

  sale.amountPaid = sale.sellingTotal;
  sale.remainingAmount = 0;
}

router.use(requireAuth);
router.use(requireTenant);

const withNames = (query) =>
  query
    .populate('warehouse', 'name')
    .populate('customer', 'name email phone')
    .populate('items.item', 'name sku itemType');

const LIST_FILTERS = {
  cash: { paymentType: 'cash' },
  credit: { paymentType: 'credit' },
  unpaid: { paymentType: 'credit', remainingAmount: { $gt: 0 } },
};

// GET /api/sales?from&to&q&filter=cash|credit|unpaid|void&limit&page
router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const soldAt = dateRange(req.query);
    const customerName = containsText(req.query.q);
    const filter = withTenantFilter(req, {
      ...(req.query.filter === 'void' ? { status: 'void' } : ACTIVE),
      ...LIST_FILTERS[req.query.filter],
      ...(soldAt && { soldAt }),
      ...(customerName && { customerName }),
    });

    await sendList(req, res, withNames(Sale.find(filter)).sort({ soldAt: -1, _id: -1 }));
  } catch (error) {
    next(error);
  }
});

async function createSale(req, session) {
  const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
  const { warehouseId, customerId, customerName, items, soldAt, amountPaid } = req.body;
  const paymentType = readPaymentType(req.body.paymentType ?? 'cash');

  let customer = null;
  if (customerId) {
    customer = await Customer.findOne({ _id: customerId, organization }).session(session);
    if (!customer) throw notFound('Customer not found');
    assertNotDeleted(customer);
  }
  if (paymentType === 'credit' && !customer) {
    throw badRequest('Choose or add a saved customer to sell on credit');
  }

  const { lines, names, discount, manufacturingTotal, sellingTotal, profit } = await buildSaleLines({
    organization,
    items,
    discount: req.body.discount,
    session,
  });

  const fromStock = await stockByItem(lines, session);
  const warehouse = fromStock.size > 0 ? await findWarehouse({ organization, warehouseId, session }) : undefined;

  const paid = paymentType === 'cash' ? sellingTotal : money(nonNegativeNumber(amountPaid ?? 0, 'Amount paid'));
  if (paid > sellingTotal) throw badRequest('Amount paid cannot be more than the sale total');

  const date = dateOr(soldAt, new Date());
  const sale = new Sale({
    organization,
    warehouse,
    customer: customer?._id,
    customerName: customer?.name || customerName,
    soldAt: date,
    items: lines,
    paymentType,
    amountPaid: paid,
    remainingAmount: money(sellingTotal - paid),
    payments: [],
    discount,
    manufacturingTotal,
    sellingTotal,
    profit,
    clientRequestId: readClientRequestId(req),
  });

  for (const [item, quantity] of fromStock) {
    await changeStock({
      organization,
      warehouse,
      item,
      itemName: names.get(item),
      delta: -quantity,
      session,
      movement: { reason: 'sale', reference: sale._id, note: sale.customerName, by: actorName(req) },
    });
  }

  if (paid > 0) {
    const ledgerEntry = await addCashEntry({
      req,
      session,
      type: 'credit',
      category: 'sale',
      amount: paid,
      entryDate: date,
      description:
        paymentType === 'cash'
          ? `Cash sale received from ${sale.customerName}`
          : `Part payment at sale from ${sale.customerName}`,
      linkedSale: sale._id,
    });
    sale.payments.push({
      amount: paid,
      paidAt: date,
      note: paymentType === 'cash' ? FULL_PAYMENT_NOTE : 'Initial partial payment',
      method: readMethod(req),
      receivedBy: actorName(req),
      ledgerEntry,
    });
  }

  await sale.save({ session });
  if (!(sale.remainingAmount > 0 && customer?.advance > 0)) return sale;
  await useAdvance({ organization, customerId: customer._id, session, paidAt: date });
  return Sale.findById(sale._id).session(session);
}

router.post('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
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

router.get('/profit/summary', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const match = withTenantFilter(req, { ...ACTIVE });

    const soldAt = dateRange(req.query);
    if (soldAt) match.soldAt = soldAt;

    // Deleted services too: they still count in the sales they were part of.
    const services = await Item.find(withTenantFilter(req, { itemType: 'service' })).distinct('_id');
    const serviceLines = { $filter: { input: '$items', cond: { $in: ['$$this.item', services] } } };

    const summary = await Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          // Before the discount, which is taken off the whole bill and not off a line.
          servicesTotal: { $sum: { $sum: { $map: { input: serviceLines, in: '$$this.lineSellingTotal' } } } },
          discountTotal: { $sum: '$discount' },
          manufacturingTotal: { $sum: '$manufacturingTotal' },
          sellingTotal: { $sum: '$sellingTotal' },
          profit: { $sum: '$profit' },
          totalSales: { $sum: 1 },
        },
      },
    ]);

    const data = summary[0] || {
      servicesTotal: 0,
      discountTotal: 0,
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
        ...ACTIVE,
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
      ...ACTIVE,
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
        ...ACTIVE,
      })
    ).sort({ soldAt: -1 });

    const paymentRecords = sales.flatMap((sale) =>
      (sale.payments || []).filter((payment) => !payment.fromAdvance).map((payment) => ({
        paymentId: payment._id,
        saleId: sale._id,
        customerName: sale.customerName,
        soldAt: sale.soldAt,
        paymentType: sale.paymentType,
        paymentAmount: payment.amount,
        paymentDate: payment.paidAt,
        receivedBy: payment.receivedBy,
        note: payment.note,
        receipt: payment.receipt,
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

    const filter = withTenantFilter(req, { ...ACTIVE });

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

router.get('/:id', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const sale = await withNames(Sale.findOne(withTenantFilter(req, { _id: req.params.id })));
    if (!sale) throw notFound('Sale not found');
    res.json(sale);
  } catch (error) {
    next(error);
  }
});

/** Loads a sale that can still be changed. */
async function findOpenSale(req, id, session) {
  const sale = await Sale.findOne(withTenantFilter(req, { _id: id })).session(session);
  if (!sale) throw notFound('Sale not found');
  if (sale.status === 'void') throw badRequest('This sale has been cancelled');
  return sale;
}

router.post('/:id/payments', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const amount = money(positiveNumber(req.body.amount, 'Payment amount'));
    const paidAt = dateOr(req.body.paidAt, new Date());
    const clientRequestId = readClientRequestId(req);

    const { sale, created } = await withTransaction(async (session) => {
      const sale = await findOpenSale(req, req.params.id, session);
      if (clientRequestId && sale.payments.some((payment) => payment.clientRequestId === clientRequestId)) {
        return { sale, created: false };
      }
      if (sale.paymentType !== 'credit') throw badRequest('This sale is already paid in full');
      if (amount > money(sale.remainingAmount)) {
        throw badRequest(`Payment is more than the remaining amount of ${money(sale.remainingAmount)}`);
      }

      const ledgerEntry = await addCashEntry({
        req,
        session,
        type: 'credit',
        category: 'customer payment',
        amount,
        entryDate: paidAt,
        description: `Payment received from ${sale.customerName}`,
        linkedSale: sale._id,
      });
      sale.payments.push({ amount, paidAt, note: req.body.note, method: readMethod(req), receivedBy: actorName(req), ledgerEntry, clientRequestId });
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
  const sale = await findOpenSale(req, req.params.id, session);
  const { organization } = sale;
  const { customerId, customerName, paymentType, soldAt, items, discount } = req.body;
  const previousType = sale.paymentType;
  const previousSoldAt = sale.soldAt;
  const previousCustomer = String(sale.customer || '');

  sale.soldAt = dateOr(soldAt, sale.soldAt);
  if (paymentType !== undefined) sale.paymentType = readPaymentType(paymentType);

  if (customerId) {
    const customer = await Customer.findOne({ _id: customerId, organization }).session(session);
    if (!customer) throw notFound('Customer not found');
    if (String(customer._id) !== previousCustomer) assertNotDeleted(customer);
    sale.customer = customer._id;
    sale.customerName = customer.name;
  } else if (customerName !== undefined) {
    sale.customer = undefined;
    sale.customerName = customerName;
  }
  if (String(sale.customer || '') !== previousCustomer && sale.payments.some((payment) => payment.receipt)) {
    throw badRequest('A customer payment covers this sale. Cancel that payment before changing the customer.');
  }
  if (String(sale.customer || '') !== previousCustomer && advanceUsedOn(sale) > 0) {
    throw badRequest('This sale used the customer\'s advance, so the customer cannot be changed. Cancel the sale instead.');
  }
  if (sale.paymentType === 'credit' && previousType === 'cash' && !sale.customer) {
    throw badRequest('Choose or add a saved customer to sell on credit');
  }

  if (items !== undefined || discount !== undefined) {
    const { lines, names, ...totals } = await buildSaleLines({
      organization,
      items:
        items ??
        sale.items.map(({ item, quantity, unitSellingPrice }) => ({ itemId: item, quantity, unitSellingPrice })),
      // Earlier versions of the app do not know about discounts, and must not remove one.
      discount: discount ?? sale.discount,
      previousLines: sale.items,
      session,
    });

    // Only the difference moves, so unchanged lines never fail a stock check.
    const before = await stockByItem(sale.items, session);
    const after = await stockByItem(lines, session);
    // Goods added to a sale that only had services until now.
    if (after.size > 0 && !sale.warehouse) {
      sale.warehouse = await findWarehouse({ organization, warehouseId: req.body.warehouseId, session });
    }
    for (const item of new Set([...before.keys(), ...after.keys()])) {
      const delta = (before.get(item) || 0) - (after.get(item) || 0);
      await changeStock({
        organization,
        warehouse: sale.warehouse,
        item,
        itemName: names.get(item),
        delta,
        session,
        movement: { reason: 'sale_edit', reference: sale._id, note: sale.customerName, by: actorName(req) },
      });
    }

    sale.items = lines;
    sale.set(totals);
  }

  await settleEditedSale({ req, sale, previousType, previousSoldAt, session });
  await sale.save({ session });
  await useAdvance({ organization, customerId: sale.customer, session });
  return Sale.findById(sale._id).session(session);
}

router.put('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const sale = await withTransaction((session) => updateSale(req, session));

    await logActivity(req, 'SALE_UPDATE', 'Sale', sale._id, {
      customerName: sale.customerName,
      sellingTotal: sale.sellingTotal,
      paymentType: sale.paymentType,
    });

    res.json(await withNames(Sale.findById(sale._id)));
  } catch (error) {
    next(error);
  }
});

async function voidSale(req, session) {
  const sale = await findOpenSale(req, req.params.id, session);

  if (sale.payments.some((payment) => payment.receipt)) {
    throw badRequest('A customer payment covers this sale. Cancel that payment first, then cancel the sale.');
  }

  for (const [item, quantity] of await stockByItem(sale.items, session)) {
    await changeStock({
      organization: sale.organization,
      warehouse: sale.warehouse,
      item,
      delta: quantity,
      session,
      movement: { reason: 'sale_void', reference: sale._id, note: sale.customerName, by: actorName(req) },
    });
  }
  await voidCashEntries({ req, session, ids: sale.payments.map((payment) => payment.ledgerEntry) });

  await returnAdvance({ sale, amount: advanceUsedOn(sale), session });
  sale.set({ status: 'void', ...voidDetails(req) });
  await sale.save({ session });
  await useAdvance({ organization: sale.organization, customerId: sale.customer, session });
  return sale;
}

const handleVoidSale = async (req, res, next) => {
  try {
    const sale = await withTransaction((session) => voidSale(req, session));
    await logActivity(req, 'SALE_VOID', 'Sale', sale._id, {
      customerName: sale.customerName,
      sellingTotal: sale.sellingTotal,
      paymentType: sale.paymentType,
    });
    res.json({ message: 'Sale cancelled', sale });
  } catch (error) {
    next(error);
  }
};

// DELETE is kept for earlier versions of the web app. Both void the sale.
router.post('/:id/void', requireRoles('admin', 'manager'), handleVoidSale);
router.delete('/:id', requireRoles('admin', 'manager'), handleVoidSale);

const handleVoidPayment = async (req, res, next) => {
  try {
    const { sale, amount } = await withTransaction(async (session) => {
      const sale = await findOpenSale(req, req.params.saleId, session);
      const payment = sale.payments.id(req.params.paymentId);
      if (!payment) throw notFound('Payment not found');
      if (payment.receipt) {
        throw badRequest('This is part of a larger customer payment. Cancel the whole payment instead.');
      }
      if (payment.fromAdvance) {
        throw badRequest('This was paid from the customer\'s advance. Cancel the sale to give the advance back.');
      }
      if (sale.paymentType === 'cash') {
        throw badRequest('This was a cash sale. If the money was not received, edit the sale and change it to Credit.');
      }

      const amount = Number(payment.amount || 0);
      await voidPayment({ req, sale, payment, session });
      sale.amountPaid = totalPaid(sale);
      sale.remainingAmount = money(sale.sellingTotal - sale.amountPaid);
      await sale.save({ session });
      await useAdvance({ organization: sale.organization, customerId: sale.customer, session });
      return { sale: await Sale.findById(sale._id).session(session), amount };
    });

    await logActivity(req, 'SALE_PAYMENT_VOID', 'Sale', sale._id, {
      amount,
      remainingAmount: sale.remainingAmount,
    });
    res.json({ message: 'Payment cancelled', sale });
  } catch (error) {
    next(error);
  }
};

router.post('/:saleId/payments/:paymentId/void', requireRoles('admin', 'manager'), handleVoidPayment);
router.delete('/:saleId/payments/:paymentId', requireRoles('admin', 'manager'), handleVoidPayment);

export default router;
