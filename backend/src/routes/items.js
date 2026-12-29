import { Router } from 'express';
import mongoose from 'mongoose';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { Item } from '../models/Item.js';
import { Purchase } from '../models/Purchase.js';
import { Sale } from '../models/Sale.js';
import { Stock } from '../models/Stock.js';
import { StockMovement } from '../models/StockMovement.js';
import { StockRequest } from '../models/StockRequest.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted, explainDuplicate, NOT_DELETED } from '../utils/deleted.js';
import { badRequest } from '../utils/errors.js';
import { nonNegativeNumber } from '../utils/values.js';

const router = Router();

/** An empty reorder level turns the low-stock warning off. */
const readReorderLevel = (value) =>
  value === undefined || value === null || value === '' ? undefined : nonNegativeNumber(value, 'Low stock level');

const readItemType = (value) => (['raw_material', 'service'].includes(value) ? value : 'finished_good');

/**
 * A service has no stock. If an item with a history became one, or the other way round,
 * cancelling an old sale would lose stock or add stock that never left.
 */
async function refuseKindChange({ _id: item, organization, name, itemType }, nextType) {
  if ((itemType === 'service') === (nextType === 'service')) return;
  const used = await Promise.all([
    Sale.exists({ organization, 'items.item': item }),
    ...[Purchase, Stock, StockMovement, StockRequest].map((Model) => Model.exists({ organization, item })),
  ]);
  if (used.some(Boolean)) {
    throw badRequest(
      `${name} was already used, so it cannot ${nextType === 'service' ? 'become' : 'stop being'} a service. Add a new item instead.`
    );
  }
}

const nameFilter = (req) => withTenantFilter(req, { name: String(req.body.name).trim() });

router.use(requireAuth);
router.use(requireTenant);

router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const filter = withTenantFilter(req, { ...NOT_DELETED });
    if (req.query.itemType) {
      filter.itemType = req.query.itemType;
    }
    const items = await Item.find(filter).sort({ name: 1 });
    res.json(items);
  } catch (error) {
    next(error);
  }
});

router.post('/', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const tags = Array.isArray(req.body.tags)
      ? req.body.tags
      : String(req.body.tags || '')
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean);

    const itemType = readItemType(req.body.itemType);
    const item = await Item.create({
      organization: new mongoose.Types.ObjectId(req.tenant.organizationId),
      name: req.body.name,
      sku: req.body.sku,
      tags,
      itemType,
      manufacturingPrice: Number(req.body.manufacturingPrice || 0),
      sellingPrice: Number(req.body.sellingPrice || 0),
      reorderLevel: itemType === 'service' ? undefined : readReorderLevel(req.body.reorderLevel),
    });

    await logActivity(req, 'ITEM_CREATE', 'Item', item._id, {
      name: item.name,
      sku: item.sku,
    });

    res.status(201).json(item);
  } catch (error) {
    next(await explainDuplicate(error, Item, nameFilter(req)));
  }
});

router.put('/:id', requireRoles('admin', 'manager'), async (req, res, next) => {
  try {
    const before = await Item.findOne(withTenantFilter(req, { _id: req.params.id }));
    if (!before) return res.status(404).json({ message: 'Item not found' });
    assertNotDeleted(before);
    const itemType = req.body.itemType === undefined ? before.itemType : readItemType(req.body.itemType);
    await refuseKindChange(before, itemType);

    const isService = itemType === 'service';
    const reorderLevel = isService ? undefined : readReorderLevel(req.body.reorderLevel);
    const item = await Item.findOneAndUpdate(
      withTenantFilter(req, { _id: req.params.id }),
      {
        $set: {
          ...(req.body.name !== undefined && { name: req.body.name }),
          ...(req.body.sku !== undefined && { sku: req.body.sku }),
          ...(req.body.tags !== undefined && {
            tags: Array.isArray(req.body.tags)
              ? req.body.tags
              : String(req.body.tags)
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean),
          }),
          ...(req.body.manufacturingPrice !== undefined && { manufacturingPrice: Number(req.body.manufacturingPrice) }),
          ...(req.body.sellingPrice !== undefined && { sellingPrice: Number(req.body.sellingPrice) }),
          ...(req.body.itemType !== undefined && { itemType }),
          ...(reorderLevel !== undefined && { reorderLevel }),
        },
        ...((isService || req.body.reorderLevel !== undefined) && reorderLevel === undefined && { $unset: { reorderLevel: 1 } }),
      },
      { new: true, runValidators: true },
    );

    if (!item) {
      return res.status(404).json({ message: 'Item not found' });
    }

    await logActivity(req, 'ITEM_UPDATE', 'Item', item._id, { name: item.name });

    res.json(item);
  } catch (error) {
    next(await explainDuplicate(error, Item, nameFilter(req)));
  }
});

export default router;
