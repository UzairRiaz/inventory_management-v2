import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { Customer } from '../models/Customer.js';
import { Quotation } from '../models/Quotation.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted } from '../utils/deleted.js';
import { badRequest, notFound } from '../utils/errors.js';
import { buildLines } from '../utils/lines.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { containsText, sendList } from '../utils/paging.js';
import { withTransaction } from '../utils/transaction.js';
import { dateRange } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);

const withNames = (query) => query.populate('customer', 'name phone').populate('items.item', 'name sku itemType');

const LIST_FILTERS = {
  open: { ...ACTIVE, sale: null },
  sold: { ...ACTIVE, sale: { $ne: null } },
  void: { status: 'void' },
};

const logFor = (req, action, { _id, customerName, sellingTotal }) =>
  logActivity(req, `QUOTATION_${action}`, 'Quotation', _id, { customerName, sellingTotal });

/** Reads the parts of the request that were sent into `quotation`, new or already saved. */
async function applyChanges(req, quotation, session) {
  const { organization } = quotation;
  const { customerId, customerName, items, discount, validUntil } = req.body;

  if (customerId) {
    const customer = await Customer.findOne({ _id: customerId, organization }).session(session);
    if (!customer) throw notFound('Customer not found');
    if (String(customer._id) !== String(quotation.customer || '')) assertNotDeleted(customer);
    quotation.set({ customer: customer._id, customerName: customer.name });
  } else if (customerName !== undefined) {
    quotation.set({ customer: undefined, customerName: String(customerName).trim() });
  }
  if (!quotation.customerName) throw badRequest('Select a customer or enter a customer name');

  if (validUntil !== undefined) quotation.validUntil = dateRange({ to: validUntil })?.$lte;

  if (quotation.isNew || items !== undefined || discount !== undefined) {
    const { lines, discount: taken, sellingTotal } = await buildLines({
      organization,
      items:
        items ??
        quotation.items.map(({ item, quantity, unitSellingPrice }) => ({ itemId: item, quantity, unitSellingPrice })),
      discount: discount ?? quotation.discount,
      previousLines: quotation.items,
      session,
    });
    // The cost is left out. The sale takes the cost of the day it is made.
    quotation.items = lines.map(({ item, quantity, unitSellingPrice, lineSellingTotal }) => ({
      item,
      quantity,
      unitSellingPrice,
      lineSellingTotal,
    }));
    quotation.set({ discount: taken, sellingTotal });
  }
}

// GET /api/quotations?filter=open|sold|void&q&limit&page
router.get('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const customerName = containsText(req.query.q);
    const filter = withTenantFilter(req, {
      ...(LIST_FILTERS[req.query.filter] || ACTIVE),
      ...(customerName && { customerName }),
    });
    await sendList(req, res, withNames(Quotation.find(filter)).sort({ quotedAt: -1, _id: -1 }));
  } catch (error) {
    next(error);
  }
});

// POST /api/quotations {customerId | customerName, items, discount?, validUntil?}
router.post('/', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const clientRequestId = readClientRequestId(req);
    const { doc: quotation, created } = await createOnce(Quotation, organization, clientRequestId, async () => {
      const quotation = new Quotation({ organization, clientRequestId, quotedBy: actorName(req) });
      await applyChanges(req, quotation, null);
      return quotation.save();
    });
    if (created) await logFor(req, 'CREATE', quotation);
    res.status(created ? 201 : 200).json(quotation);
  } catch (error) {
    next(error);
  }
});

router.get('/:id', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const quotation = await withNames(Quotation.findOne(withTenantFilter(req, { _id: req.params.id })));
    if (!quotation) throw notFound('Quotation not found');
    res.json(quotation);
  } catch (error) {
    next(error);
  }
});

/** Changes a quotation that is still open. Fails if a sale is made from it at the same moment. */
const changeOpen = (req, change) =>
  withTransaction(async (session) => {
    const quotation = await Quotation.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
    if (!quotation) throw notFound('Quotation not found');
    if (quotation.status === 'void') throw badRequest('This quotation has been cancelled');
    if (quotation.sale) throw badRequest('This quotation was already sold');
    await change(quotation, session);
    return quotation.save({ session });
  });

router.put('/:id', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const quotation = await changeOpen(req, (record, session) => applyChanges(req, record, session));
    await logFor(req, 'UPDATE', quotation);
    res.json(await withNames(Quotation.findById(quotation._id)));
  } catch (error) {
    next(error);
  }
});

router.post('/:id/void', requireRoles('admin', 'manager', 'staff'), async (req, res, next) => {
  try {
    const quotation = await changeOpen(req, (record) => record.set({ status: 'void', ...voidDetails(req) }));
    await logFor(req, 'VOID', quotation);
    res.json({ message: 'Quotation cancelled', quotation });
  } catch (error) {
    next(error);
  }
});

export default router;
