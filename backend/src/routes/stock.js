import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { Stock } from '../models/Stock.js';
import { StockRequest } from '../models/StockRequest.js';
import { Warehouse } from '../models/Warehouse.js';
import { Item } from '../models/Item.js';
import { logActivity } from '../utils/activity.js';
import { badRequest, notFound } from '../utils/errors.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { changeStock } from '../utils/stock.js';
import { withTransaction } from '../utils/transaction.js';
import { nonNegativeNumber, positiveNumber } from '../utils/values.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);

/** Validates an adjustment and returns the records it refers to. */
async function readAdjustment(req) {
  const { warehouseId, itemId, type } = req.body;
  if (!warehouseId || !itemId) throw badRequest('Select a warehouse and an item');
  if (!['IN', 'OUT'].includes(type)) throw badRequest('Choose whether stock is added or removed');
  const quantity = positiveNumber(req.body.quantity, 'Quantity');

  const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
  const [warehouse, item] = await Promise.all([
    Warehouse.findOne({ _id: warehouseId, organization }),
    Item.findOne({ _id: itemId, organization }),
  ]);
  if (!warehouse || !item) throw notFound('Warehouse or item not found');

  return { organization, warehouse, item, type, quantity };
}

router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const query = withTenantFilter(req, req.query.warehouseId ? { warehouse: req.query.warehouseId } : {});

    const stock = await Stock.find(query)
      .populate('warehouse', 'name location')
      .populate('item', 'name sku tags manufacturingPrice sellingPrice')
      .sort({ updatedAt: -1 });

    res.json(stock);
  } catch (error) {
    next(error);
  }
});

router.post('/adjust', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const { organization, warehouse, item, type, quantity } = await readAdjustment(req);
    const { manufacturingPrice } = req.body;
    const newCost =
      type === 'IN' && manufacturingPrice !== undefined && manufacturingPrice !== ''
        ? nonNegativeNumber(manufacturingPrice, 'Cost price')
        : undefined;

    const stock = await withTransaction(async (session) => {
      if (newCost !== undefined) {
        await Item.updateOne({ _id: item._id, organization }, { $set: { manufacturingPrice: newCost } }, { session });
      }
      return changeStock({
        organization,
        warehouse: warehouse._id,
        item: item._id,
        itemName: item.name,
        delta: type === 'IN' ? quantity : -quantity,
        session,
      });
    });

    await logActivity(req, 'STOCK_ADJUST', 'Stock', stock._id, {
      warehouseId: String(warehouse._id),
      itemId: String(item._id),
      itemName: item.name,
      type,
      quantity,
      resultingQuantity: stock.quantity,
      ...(newCost !== undefined && { manufacturingPriceUpdated: newCost }),
    });

    res.json(stock);
  } catch (error) {
    next(error);
  }
});

router.get('/requests', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const filter = withTenantFilter(req, {});
    if (['pending', 'approved', 'rejected'].includes(req.query.status)) filter.status = req.query.status;
    if (req.auth.role === 'staff') filter.requestedBy = req.auth.sub;

    const requests = await StockRequest.find(filter)
      .populate('warehouse', 'name')
      .populate('item', 'name')
      .sort({ createdAt: -1 })
      .limit(100);
    res.json(requests);
  } catch (error) {
    next(error);
  }
});

router.post('/requests', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const { organization, warehouse, item, type, quantity } = await readAdjustment(req);
    const clientRequestId = readClientRequestId(req);

    const { doc: request, created } = await createOnce(StockRequest, organization, clientRequestId, () =>
      StockRequest.create({
        organization,
        warehouse: warehouse._id,
        item: item._id,
        type,
        quantity,
        reason: req.body.reason,
        requestedBy: req.auth.sub,
        requestedByName: req.auth.name || req.auth.email,
        clientRequestId,
      })
    );

    if (created) {
      await logActivity(req, 'STOCK_REQUEST_CREATE', 'StockRequest', request._id, { itemName: item.name });
    }
    res.status(created ? 201 : 200).json(request);
  } catch (error) {
    next(error);
  }
});

router.post('/requests/:id/:decision(approve|reject)', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const approve = req.params.decision === 'approve';

    const request = await withTransaction(async (session) => {
      const request = await StockRequest.findOne(withTenantFilter(req, { _id: req.params.id }))
        .populate('item', 'name')
        .session(session);
      if (!request) throw notFound('Request not found');
      if (request.status !== 'pending') throw badRequest(`This request was already ${request.status}`);

      if (approve) {
        await changeStock({
          organization: request.organization,
          warehouse: request.warehouse,
          item: request.item._id,
          itemName: request.item.name,
          delta: request.type === 'IN' ? request.quantity : -request.quantity,
          session,
        });
      }

      request.status = approve ? 'approved' : 'rejected';
      request.decidedBy = req.auth.sub;
      request.decidedByName = req.auth.name || req.auth.email;
      request.decidedAt = new Date();
      return request.save({ session });
    });

    await logActivity(req, approve ? 'STOCK_REQUEST_APPROVE' : 'STOCK_REQUEST_REJECT', 'StockRequest', request._id, {
      itemName: request.item.name,
      type: request.type,
      quantity: request.quantity,
    });
    res.json(request);
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const stock = await Stock.findOneAndDelete(withTenantFilter(req, { _id: req.params.id }));

    if (!stock) {
      return res.status(404).json({ message: 'Stock entry not found' });
    }

    await logActivity(req, 'STOCK_DELETE', 'Stock', stock._id, {
      warehouseId: String(stock.warehouse),
      itemId: String(stock.item),
      quantity: stock.quantity,
    });

    res.json({ message: 'Stock entry deleted' });
  } catch (error) {
    next(error);
  }
});

export default router;
