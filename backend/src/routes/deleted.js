import { Router } from 'express';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { Customer } from '../models/Customer.js';
import { Item } from '../models/Item.js';
import { Stock } from '../models/Stock.js';
import { StockRequest } from '../models/StockRequest.js';
import { Vendor } from '../models/Vendor.js';
import { Warehouse } from '../models/Warehouse.js';
import { logActivity } from '../utils/activity.js';
import { bringBack, DELETED, NOT_DELETED } from '../utils/deleted.js';
import { loadDues } from '../utils/dues.js';
import { badRequest, notFound } from '../utils/errors.js';
import { supplierBalances } from '../utils/suppliers.js';
import { withTransaction } from '../utils/transaction.js';
import { money, roundQuantity } from '../utils/values.js';
import { actorName } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager'));

const rupees = (value) => `Rs ${money(value).toLocaleString('en-US')}`;

async function refuseWaitingRequest(filter, session) {
  if (await StockRequest.exists({ ...filter, status: 'pending' }).session(session)) {
    throw badRequest('A stock request for this is waiting for an answer.');
  }
}

/**
 * What can be deleted. `refuseIfUsed` stops a delete that would hide stock or money.
 * `detail` tells apart two records with the same name.
 */
const KINDS = {
  item: {
    Model: Item,
    detail: 'sku',
    async refuseIfUsed({ _id: item, organization, name }, session) {
      const rows = await Stock.find({ organization, item }).session(session).lean();
      const left = roundQuantity(rows.reduce((sum, row) => sum + row.quantity, 0));
      if (left > 0) throw badRequest(`${name} still has ${left} in stock. Sell or remove the stock first.`);
      await refuseWaitingRequest({ organization, item }, session);
    },
  },
  warehouse: {
    Model: Warehouse,
    detail: 'location',
    async refuseIfUsed({ _id: warehouse, organization, name }, session) {
      const others = await Warehouse.countDocuments({ organization, _id: { $ne: warehouse }, ...NOT_DELETED }).session(session);
      if (others === 0) throw badRequest('You need at least one warehouse.');
      const items = await Stock.countDocuments({ organization, warehouse, quantity: { $gt: 0 } }).session(session);
      if (items > 0) {
        throw badRequest(`${name} still has stock of ${items} ${items === 1 ? 'item' : 'items'}. Sell or remove the stock first.`);
      }
      await refuseWaitingRequest({ organization, warehouse }, session);
    },
  },
  customer: {
    Model: Customer,
    detail: 'phone',
    async refuseIfUsed(customer, session) {
      const { total } = await loadDues(customer, session);
      if (total > 0) throw badRequest(`${customer.name} still owes ${rupees(total)}.`);
      if (customer.advance > 0) throw badRequest(`${customer.name} still has an advance of ${rupees(customer.advance)}.`);
    },
  },
  supplier: {
    Model: Vendor,
    detail: 'phone',
    async refuseIfUsed({ _id, organization, name }, session) {
      const row = (await supplierBalances(organization, session)).find((supplier) => String(supplier.vendorId) === String(_id));
      if (row.owed > 0) throw badRequest(`You still owe ${name} ${rupees(row.owed)}.`);
      if (row.owed < 0) throw badRequest(`You still have an advance of ${rupees(-row.owed)} with ${name}.`);
    },
  },
};

const describe = (kind, record) => ({
  kind,
  _id: record._id,
  name: record.name,
  detail: record[KINDS[kind].detail],
  deletedAt: record.deletedAt,
  deletedBy: record.deletedBy,
});

router.param('kind', (req, _res, next, kind) => next(Object.hasOwn(KINDS, kind) ? undefined : notFound('Not found')));

async function findRecord(req, session = null) {
  const { kind, id } = req.params;
  const record = await KINDS[kind].Model.findOne(withTenantFilter(req, { _id: id })).session(session);
  if (!record) throw notFound(`This ${kind} was not found`);
  return record;
}

const logFor = (req, action, record) => {
  const type = KINDS[req.params.kind].Model.modelName;
  return logActivity(req, `${type.toUpperCase()}_${action}`, type, record._id, { name: record.name });
};

// GET /api/deleted — everything deleted, newest first
router.get('/', async (req, res, next) => {
  try {
    const lists = await Promise.all(
      Object.entries(KINDS).map(async ([kind, { Model }]) => {
        const records = await Model.find(withTenantFilter(req, DELETED)).lean();
        return records.map((record) => describe(kind, record));
      })
    );
    res.json(lists.flat().sort((a, b) => b.deletedAt - a.deletedAt));
  } catch (error) {
    next(error);
  }
});

// POST /api/deleted/:kind/:id — deletes a record. Doing it twice changes nothing.
router.post('/:kind/:id', async (req, res, next) => {
  try {
    const { Model, refuseIfUsed } = KINDS[req.params.kind];
    const { record, changed } = await withTransaction(async (session) => {
      const record = await findRecord(req, session);
      if (record.deletedAt) return { record, changed: false };
      await refuseIfUsed(record, session);
      const details = { deletedAt: new Date(), deletedBy: actorName(req) };
      await Model.updateOne({ _id: record._id }, { $set: details }, { session, timestamps: false });
      return { record: record.set(details), changed: true };
    });
    if (changed) await logFor(req, 'DELETE', record);
    res.json(describe(req.params.kind, record));
  } catch (error) {
    next(error);
  }
});

// POST /api/deleted/:kind/:id/restore — brings it back
router.post('/:kind/:id/restore', async (req, res, next) => {
  try {
    const record = await findRecord(req);
    const { modifiedCount } = await bringBack(KINDS[req.params.kind].Model, record._id);
    if (modifiedCount > 0) await logFor(req, 'RESTORE', record);
    res.json(describe(req.params.kind, await findRecord(req)));
  } catch (error) {
    next(error);
  }
});

export default router;
