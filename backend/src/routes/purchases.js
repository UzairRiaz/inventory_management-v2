import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { Purchase } from '../models/Purchase.js';
import { Item } from '../models/Item.js';
import { SupplierEntry } from '../models/SupplierEntry.js';
import { Vendor } from '../models/Vendor.js';
import { Warehouse } from '../models/Warehouse.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted } from '../utils/deleted.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { containsText, exactText, sendList } from '../utils/paging.js';
import { changeStock } from '../utils/stock.js';
import { advanceUsedOn, returnAdvance, settleSuppliers, supplierBalances } from '../utils/suppliers.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, dateRange, money, nonNegativeNumber, positiveNumber, roundQuantity } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
// Purchases show cost prices, so staff have no access to them.
router.use(requireRoles('admin', 'manager'));

const withNames = (query) =>
  query
    .populate('item', 'name sku manufacturingPrice sellingPrice itemType')
    .populate('warehouse', 'name')
    .populate('vendor', 'name phone email');

const itemNameOf = (purchase) => purchase.item?.name || 'item';
const paidTo = (purchase) => (purchase.supplier ? ` to ${purchase.supplier}` : '');

// GET /api/purchases?from&to&q&filter=unpaid|void&vendorId&supplier&limit&page
router.get('/', async (req, res, next) => {
  try {
    const { filter, vendorId, supplier, q } = req.query;
    const purchasedAt = dateRange(req.query);
    const search = containsText(q);
    const conditions = [filter === 'void' ? { status: 'void' } : ACTIVE];

    if (filter === 'unpaid') conditions.push({ paymentType: 'credit', remainingAmount: { $gt: 0 } });
    if (purchasedAt) conditions.push({ purchasedAt });
    // Older purchases only have the supplier's name, so a vendor can be matched by either.
    const from = [vendorId && { vendor: vendorId }, supplier && { supplier: exactText(supplier) }].filter(Boolean);
    if (from.length > 0) conditions.push({ $or: from });
    if (req.query.noSupplier) conditions.push({ vendor: null, supplier: { $in: [null, ''] } });
    if (search) {
      const items = await Item.find(withTenantFilter(req, { name: search })).distinct('_id');
      conditions.push({ $or: [{ supplier: search }, { item: { $in: items } }] });
    }

    const query = Purchase.find(withTenantFilter(req, { $and: conditions }));
    await sendList(req, res, withNames(query).sort({ purchasedAt: -1, _id: -1 }));
  } catch (err) {
    next(err);
  }
});

// GET /api/purchases/summary — what we owe suppliers in total
router.get('/summary', async (req, res, next) => {
  try {
    const unpaid = { remainingAmount: { $gt: 0 }, ...ACTIVE };
    const total = { $group: { _id: null, totalToPay: { $sum: '$remainingAmount' } } };
    const [purchases, entries] = await Promise.all([
      Purchase.aggregate([{ $match: withTenantFilter(req, { paymentType: 'credit', ...unpaid }) }, total]),
      SupplierEntry.aggregate([{ $match: withTenantFilter(req, unpaid) }, total]),
    ]);

    res.json({ totalToPay: money((purchases[0]?.totalToPay || 0) + (entries[0]?.totalToPay || 0)) });
  } catch (err) {
    next(err);
  }
});

// GET /api/purchases/suppliers — every supplier with what we owe them
router.get('/suppliers', async (req, res, next) => {
  try {
    const rows = await supplierBalances(req.tenant.organizationId);
    res.json(rows.filter((row) => row.owed !== 0 || !row.deletedAt));
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const purchase = await withNames(Purchase.findOne(withTenantFilter(req, { _id: req.params.id })));
    if (!purchase) throw notFound('Purchase not found');
    res.json(purchase);
  } catch (err) {
    next(err);
  }
});

/** Finds the purchased item, creating raw materials by name the first time they are bought. */
async function resolvePurchasedItem({ organization, category, itemId, rawMaterialName, price, session }) {
  if (category === 'item') {
    const item = await Item.findOne({ _id: itemId, organization }).session(session);
    if (!item) throw notFound('Item not found');
    assertNotDeleted(item);
    if (item.itemType === 'service') throw badRequest(`${item.name} is a service, so it cannot be bought into stock`);
    if ((item.itemType || 'finished_good') !== 'finished_good') throw badRequest('Selected item must be a finished good');
    return item;
  }

  const name = String(rawMaterialName || '').trim();
  const existing = await Item.findOne({ organization, name }).session(session);
  if (existing) {
    if (existing.itemType !== 'raw_material') {
      assertNotDeleted(existing);
      throw badRequest(`An item with this name already exists as a ${existing.itemType === 'service' ? 'service' : 'finished good'}`);
    }
    // If it was deleted, adding its stock brings it back.
    return existing;
  }

  const [created] = await Item.create(
    [{ organization, name, itemType: 'raw_material', manufacturingPrice: price, sellingPrice: 0 }],
    { session }
  );
  return created;
}

async function createPurchase(req, session) {
  const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
  const { warehouseId, itemId, rawMaterialName, supplier, vendorId, note, paymentType = 'cash' } = req.body;
  const category = req.body.purchaseCategory === 'raw_material' ? 'raw_material' : 'item';
  const quantity = roundQuantity(positiveNumber(req.body.quantity, 'Quantity'));
  const price = nonNegativeNumber(req.body.unitPrice || 0, 'Price');

  if (!['cash', 'credit'].includes(paymentType)) throw badRequest('Payment type must be cash or credit');
  if (!warehouseId) throw badRequest('Select a warehouse');
  if (category === 'item' && !itemId) throw badRequest('Select an item');
  if (category === 'raw_material' && !String(rawMaterialName || '').trim()) throw badRequest('Enter the raw material name');
  if (category === 'raw_material' && !vendorId) throw badRequest('Select a vendor for raw material purchases');

  const warehouse = await Warehouse.findOne({ _id: warehouseId, organization }).session(session);
  if (!warehouse) throw notFound('Warehouse not found');
  assertNotDeleted(warehouse);
  const vendor = vendorId ? await Vendor.findOne({ _id: vendorId, organization }).session(session) : null;
  if (vendorId && !vendor) throw notFound('Vendor not found');
  assertNotDeleted(vendor);

  const item = await resolvePurchasedItem({ organization, category, itemId, rawMaterialName, price, session });
  if (price > 0 && item.manufacturingPrice !== price) {
    item.manufacturingPrice = price;
    await item.save({ session });
  }

  const totalAmount = money(quantity * price);
  const paidAmount = paymentType === 'cash' ? totalAmount : 0;
  const purchasedAt = dateOr(req.body.purchasedAt, new Date());

  const purchase = new Purchase({
    organization,
    warehouse: warehouse._id,
    item: item._id,
    purchaseCategory: category,
    vendor: vendor?._id,
    quantity,
    unitPrice: price,
    totalAmount,
    supplier: vendor?.name || supplier || '',
    note: note || '',
    paymentType,
    paidAmount,
    remainingAmount: money(totalAmount - paidAmount),
    purchasedAt,
    clientRequestId: readClientRequestId(req),
    payments: [],
  });

  await changeStock({
    organization,
    warehouse: warehouse._id,
    item: item._id,
    itemName: item.name,
    delta: quantity,
    session,
    movement: { reason: 'purchase', reference: purchase._id, note: purchase.supplier, by: actorName(req) },
  });

  if (paidAmount > 0) {
    const ledgerEntry = await addCashEntry({
      req,
      session,
      type: 'debit',
      category: 'purchase',
      amount: paidAmount,
      entryDate: purchasedAt,
      description: `Purchase of ${item.name}${paidTo(purchase)}`,
      linkedPurchase: purchase._id,
    });
    purchase.payments.push({
      amount: paidAmount,
      paidAt: purchasedAt,
      note: 'Full payment at purchase',
      recordedBy: actorName(req),
      method: readMethod(req),
      ledgerEntry,
    });
  }

  await purchase.save({ session });
  await settleSuppliers(organization, session, purchasedAt);
  return Purchase.findById(purchase._id).session(session);
}

// POST /api/purchases — create purchase (+ adjusts stock, + updates item mfg price)
router.post('/', async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { doc: purchase, created } = await createOnce(Purchase, organization, readClientRequestId(req), () =>
      withTransaction((session) => createPurchase(req, session))
    );

    if (created) {
      await logActivity(req, 'PURCHASE_CREATE', 'Purchase', purchase._id, {
        itemId: String(purchase.item),
        purchaseCategory: purchase.purchaseCategory,
        quantity: purchase.quantity,
        paymentType: purchase.paymentType,
        totalAmount: purchase.totalAmount,
        supplier: purchase.supplier,
      });
    }

    res.status(created ? 201 : 200).json(purchase);
  } catch (err) {
    next(err);
  }
});

async function updatePurchase(req, session) {
  const purchase = await Purchase.findOne(withTenantFilter(req, { _id: req.params.id, ...ACTIVE })).session(session);
  if (!purchase) throw notFound('Purchase not found');
  const { organization } = purchase;
  const { supplier, note, purchasedAt, vendorId } = req.body;
  const previousVendor = String(purchase.vendor || '');

  if (supplier !== undefined) purchase.supplier = supplier;
  if (note !== undefined) purchase.note = note;
  if (purchasedAt !== undefined) purchase.purchasedAt = dateOr(purchasedAt, purchase.purchasedAt);
  if (vendorId) {
    const vendor = await Vendor.findOne({ _id: vendorId, organization }).session(session);
    if (!vendor) throw notFound('Vendor not found');
    if (String(vendor._id) !== previousVendor) assertNotDeleted(vendor);
    purchase.vendor = vendor._id;
    purchase.supplier = vendor.name;
  } else if (vendorId !== undefined) {
    purchase.vendor = null;
  }
  if (String(purchase.vendor || '') !== previousVendor && advanceUsedOn(purchase) > 0) {
    throw badRequest('This was paid from the supplier\'s account, so the supplier cannot be changed. Cancel the purchase instead.');
  }

  await purchase.save({ session });
  await settleSuppliers(organization, session);
}

// PUT /api/purchases/:id — edit supplier / note / date
router.put('/:id', async (req, res, next) => {
  try {
    const { supplier, note } = req.body;
    await withTransaction((session) => updatePurchase(req, session));
    await logActivity(req, 'PURCHASE_UPDATE', 'Purchase', req.params.id, { supplier, note });

    res.json(await withNames(Purchase.findById(req.params.id)));
  } catch (err) {
    next(err);
  }
});

/** Loads a purchase that can still be changed. */
async function findOpenPurchase(req, session) {
  const purchase = await Purchase.findOne(withTenantFilter(req, { _id: req.params.id }))
    .populate('item', 'name sku')
    .populate('warehouse', 'name')
    .session(session);
  if (!purchase) throw notFound('Purchase not found');
  if (purchase.status === 'void') throw badRequest('This purchase has been cancelled');
  return purchase;
}

const handleVoidPurchase = async (req, res, next) => {
  try {
    const purchase = await withTransaction(async (session) => {
      const purchase = await findOpenPurchase(req, session);

      await changeStock({
        organization: purchase.organization,
        warehouse: purchase.warehouse._id,
        item: purchase.item._id,
        delta: -purchase.quantity,
        session,
        movement: {
          reason: 'purchase_void',
          reference: purchase._id,
          note: purchase.supplier,
          by: actorName(req),
        },
        shortageMessage: (available) =>
          `Cannot cancel this purchase: only ${available} of the ${purchase.quantity} units are still in stock.`,
      });
      await voidCashEntries({ req, session, ids: purchase.payments.map((payment) => payment.ledgerEntry) });

      purchase.set({ status: 'void', ...voidDetails(req) });
      await purchase.save({ session });
      await returnAdvance({ record: purchase, amount: advanceUsedOn(purchase), session });
      await settleSuppliers(purchase.organization, session);
      return purchase;
    });

    await logActivity(req, 'PURCHASE_VOID', 'Purchase', purchase._id, {
      itemName: itemNameOf(purchase),
      quantity: purchase.quantity,
      totalAmount: purchase.totalAmount,
    });
    res.json({ message: 'Purchase cancelled and stock taken back', purchase });
  } catch (err) {
    next(err);
  }
};

// DELETE is kept for earlier versions of the web app. Both void the purchase.
router.post('/:id/void', handleVoidPurchase);
router.delete('/:id', handleVoidPurchase);

// POST /api/purchases/:id/payments — record a repayment on a credit purchase
router.post('/:id/payments', async (req, res, next) => {
  try {
    const amount = money(positiveNumber(req.body.amount, 'Payment amount'));
    const paidAt = dateOr(req.body.paidAt, new Date());
    const clientRequestId = readClientRequestId(req);

    const { purchase, created } = await withTransaction(async (session) => {
      const purchase = await findOpenPurchase(req, session);
      if (clientRequestId && purchase.payments.some((payment) => payment.clientRequestId === clientRequestId)) {
        return { purchase, created: false };
      }
      if (purchase.paymentType !== 'credit') throw badRequest('This purchase is already paid in full');
      if (amount > money(purchase.remainingAmount)) {
        throw badRequest(`Payment is more than the remaining balance of ${money(purchase.remainingAmount)}`);
      }

      const ledgerEntry = await addCashEntry({
        req,
        session,
        type: 'debit',
        category: 'supplier payment',
        amount,
        entryDate: paidAt,
        description: `Payment for ${itemNameOf(purchase)}${paidTo(purchase)}`,
        linkedPurchase: purchase._id,
      });
      purchase.payments.push({
        amount,
        paidAt,
        note: req.body.note || '',
        recordedBy: actorName(req),
        method: readMethod(req),
        ledgerEntry,
        clientRequestId,
      });
      purchase.paidAmount = money(purchase.paidAmount + amount);
      purchase.remainingAmount = money(purchase.remainingAmount - amount);
      await purchase.save({ session });
      return { purchase, created: true };
    });

    if (created) {
      await logActivity(req, 'PURCHASE_PAYMENT', 'Purchase', purchase._id, {
        amount,
        remainingAmount: purchase.remainingAmount,
      });
    }
    res.json(purchase);
  } catch (err) {
    next(err);
  }
});

const handleVoidPayment = async (req, res, next) => {
  try {
    const { purchase, amount } = await withTransaction(async (session) => {
      const purchase = await findOpenPurchase(req, session);
      const payment = purchase.payments.id(req.params.paymentId);
      if (!payment) throw notFound('Payment not found');
      if (payment.fromAdvance) {
        throw badRequest('This was paid from the supplier\'s account. Cancel the debit entry there instead.');
      }

      const amount = Number(payment.amount || 0);
      purchase.voidedPayments.push({ ...payment.toObject(), ...voidDetails(req) });
      payment.deleteOne();
      await voidCashEntries({ req, session, ids: [payment.ledgerEntry] });

      purchase.paidAmount = money(Math.max(0, purchase.paidAmount - amount));
      purchase.remainingAmount = money(purchase.totalAmount - purchase.paidAmount);
      // Without its payment a cash purchase is money we owe, so it must show as payable.
      purchase.paymentType = 'credit';
      await purchase.save({ session });
      await settleSuppliers(purchase.organization, session);
      return { purchase: await Purchase.findById(purchase._id).session(session), amount };
    });

    await logActivity(req, 'PURCHASE_PAYMENT_VOID', 'Purchase', purchase._id, {
      amount,
      remainingAmount: purchase.remainingAmount,
    });
    res.json({ message: 'Payment cancelled', purchase });
  } catch (err) {
    next(err);
  }
};

router.post('/:id/payments/:paymentId/void', handleVoidPayment);
router.delete('/:id/payments/:paymentId', handleVoidPayment);

export default router;
