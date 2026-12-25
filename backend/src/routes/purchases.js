import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { Purchase } from '../models/Purchase.js';
import { Item } from '../models/Item.js';
import { Vendor } from '../models/Vendor.js';
import { Warehouse } from '../models/Warehouse.js';
import { logActivity } from '../utils/activity.js';
import { badRequest, notFound } from '../utils/errors.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { changeStock } from '../utils/stock.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, money, nonNegativeNumber, positiveNumber } from '../utils/values.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);

// GET /api/purchases — list all purchases
router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const purchases = await Purchase.find(withTenantFilter(req))
      .populate('item', 'name sku manufacturingPrice sellingPrice itemType')
      .populate('warehouse', 'name')
      .populate('vendor', 'name phone email')
      .sort({ purchasedAt: -1 });

    res.json(purchases);
  } catch (err) {
    next(err);
  }
});

// GET /api/purchases/summary — total credit purchases outstanding (amount we owe)
router.get('/summary', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const result = await Purchase.aggregate([
      { $match: withTenantFilter(req, { paymentType: 'credit', remainingAmount: { $gt: 0 } }) },
      { $group: { _id: null, totalToPay: { $sum: '$remainingAmount' } } },
    ]);

    res.json({ totalToPay: result[0]?.totalToPay || 0 });
  } catch (err) {
    next(err);
  }
});

/** Finds the purchased item, creating raw materials by name the first time they are bought. */
async function resolvePurchasedItem({ organization, category, itemId, rawMaterialName, price, session }) {
  if (category === 'item') {
    const item = await Item.findOne({ _id: itemId, organization }).session(session);
    if (!item) throw notFound('Item not found');
    if ((item.itemType || 'finished_good') !== 'finished_good') throw badRequest('Selected item must be a finished good');
    return item;
  }

  const name = String(rawMaterialName || '').trim();
  const existing = await Item.findOne({ organization, name }).session(session);
  if (existing) {
    if (existing.itemType !== 'raw_material') {
      throw badRequest('An item with this name already exists as a finished good');
    }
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
  const quantity = positiveNumber(req.body.quantity, 'Quantity');
  const price = nonNegativeNumber(req.body.unitPrice || 0, 'Price');

  if (!['cash', 'credit'].includes(paymentType)) throw badRequest('Payment type must be cash or credit');
  if (!warehouseId) throw badRequest('Select a warehouse');
  if (category === 'item' && !itemId) throw badRequest('Select an item');
  if (category === 'raw_material' && !String(rawMaterialName || '').trim()) throw badRequest('Enter the raw material name');
  if (category === 'raw_material' && !vendorId) throw badRequest('Select a vendor for raw material purchases');

  const warehouse = await Warehouse.findOne({ _id: warehouseId, organization }).session(session);
  if (!warehouse) throw notFound('Warehouse not found');
  const vendor = vendorId ? await Vendor.findOne({ _id: vendorId, organization }).session(session) : null;
  if (vendorId && !vendor) throw notFound('Vendor not found');

  const item = await resolvePurchasedItem({ organization, category, itemId, rawMaterialName, price, session });
  if (price > 0 && item.manufacturingPrice !== price) {
    item.manufacturingPrice = price;
    await item.save({ session });
  }

  await changeStock({ organization, warehouse: warehouse._id, item: item._id, itemName: item.name, delta: quantity, session });

  const totalAmount = money(quantity * price);
  const paidAmount = paymentType === 'cash' ? totalAmount : 0;
  const purchasedAt = dateOr(req.body.purchasedAt, new Date());

  const [purchase] = await Purchase.create(
    [
      {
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
        payments:
          paidAmount > 0
            ? [
                {
                  amount: paidAmount,
                  paidAt: purchasedAt,
                  note: 'Full payment at purchase',
                  recordedBy: req.auth.name || req.auth.email,
                },
              ]
            : [],
      },
    ],
    { session }
  );
  return purchase;
}

// POST /api/purchases — create purchase (+ adjusts stock, + updates item mfg price)
router.post('/', requireRoles('admin', 'manager'), async (req, res, next) => {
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

// PUT /api/purchases/:id — edit supplier / note / date
router.put('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { supplier, note, purchasedAt, vendorId } = req.body;

    const update = {};
    if (supplier !== undefined) update.supplier = supplier;
    if (note !== undefined) update.note = note;
    if (purchasedAt !== undefined) update.purchasedAt = dateOr(purchasedAt);
    if (vendorId !== undefined) {
      if (vendorId) {
        const vendor = await Vendor.findOne({ _id: vendorId, organization });
        if (!vendor) return res.status(404).json({ message: 'Vendor not found' });
        update.vendor = vendor._id;
        update.supplier = vendor.name;
      } else {
        update.vendor = null;
      }
    }

    const purchase = await Purchase.findOneAndUpdate(
      { _id: req.params.id, organization },
      { $set: update },
      { new: true },
    )
      .populate('item', 'name sku itemType')
      .populate('warehouse', 'name')
      .populate('vendor', 'name phone email');

    if (!purchase) return res.status(404).json({ message: 'Purchase not found' });

    await logActivity(req, 'PURCHASE_UPDATE', 'Purchase', purchase._id, { supplier, note });

    res.json(purchase);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/purchases/:id — void purchase and reverse stock
router.delete('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const purchase = await withTransaction(async (session) => {
      const purchase = await Purchase.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
      if (!purchase) throw notFound('Purchase not found');

      await changeStock({
        organization: purchase.organization,
        warehouse: purchase.warehouse,
        item: purchase.item,
        delta: -purchase.quantity,
        session,
        shortageMessage: (available) =>
          `Cannot void this purchase: only ${available} of the ${purchase.quantity} units are still in stock.`,
      });
      await Purchase.deleteOne({ _id: purchase._id }).session(session);
      return purchase;
    });

    await logActivity(req, 'PURCHASE_DELETE', 'Purchase', purchase._id, {
      deletedPurchase: purchase.toObject({ flattenObjectIds: true }),
    });

    res.json({ message: 'Purchase voided and stock reversed' });
  } catch (err) {
    next(err);
  }
});

// POST /api/purchases/:id/payments — record a repayment on a credit purchase
router.post('/:id/payments', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const amount = money(positiveNumber(req.body.amount, 'Payment amount'));
    const paidAt = dateOr(req.body.paidAt, new Date());
    const clientRequestId = readClientRequestId(req);

    const { purchase, created } = await withTransaction(async (session) => {
      const purchase = await Purchase.findOne(withTenantFilter(req, { _id: req.params.id }))
        .populate('item', 'name sku')
        .populate('warehouse', 'name')
        .session(session);
      if (!purchase) throw notFound('Purchase not found');
      if (clientRequestId && purchase.payments.some((payment) => payment.clientRequestId === clientRequestId)) {
        return { purchase, created: false };
      }
      if (purchase.paymentType !== 'credit') throw badRequest('This purchase is already paid in full');
      if (amount > money(purchase.remainingAmount)) {
        throw badRequest(`Payment is more than the remaining balance of ${money(purchase.remainingAmount)}`);
      }

      purchase.payments.push({
        amount,
        paidAt,
        note: req.body.note || '',
        recordedBy: req.auth.name || req.auth.email || '',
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

// DELETE /api/purchases/:id/payments/:paymentId — reverse a recorded payment
router.delete('/:id/payments/:paymentId', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const { purchase, amount } = await withTransaction(async (session) => {
      const purchase = await Purchase.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
      if (!purchase) throw notFound('Purchase not found');

      const payment = purchase.payments.id(req.params.paymentId);
      if (!payment) throw notFound('Payment not found');

      const amount = Number(payment.amount || 0);
      purchase.paidAmount = money(Math.max(0, purchase.paidAmount - amount));
      purchase.remainingAmount = money(purchase.totalAmount - purchase.paidAmount);
      // Without its payment a cash purchase is money we owe, so it must show as payable.
      purchase.paymentType = 'credit';
      payment.deleteOne();
      await purchase.save({ session });
      return { purchase, amount };
    });

    await logActivity(req, 'PURCHASE_PAYMENT_DELETE', 'Purchase', purchase._id, {
      amount,
      remainingAmount: purchase.remainingAmount,
    });

    res.json({ message: 'Payment deleted', purchase });
  } catch (err) {
    next(err);
  }
});

export default router;
