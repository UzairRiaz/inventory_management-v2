import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { SupplierEntry } from '../models/SupplierEntry.js';
import { Vendor } from '../models/Vendor.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted } from '../utils/deleted.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { sendList } from '../utils/paging.js';
import { advanceUsedOn, returnAdvance, settleSuppliers, takeBackAdvance } from '../utils/suppliers.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, money, positiveNumber } from '../utils/values.js';
import { ACTIVE, actorName, voidDetails } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
// Like purchases, staff do not see what we owe suppliers.
router.use(requireRoles('admin', 'manager'));

// GET /api/supplier-entries?vendorId&limit&page
router.get('/', async (req, res, next) => {
  try {
    const { vendorId } = req.query;
    const query = SupplierEntry.find(withTenantFilter(req, { ...ACTIVE, ...(vendorId && { vendor: vendorId }) }));
    await sendList(req, res, query.select('-payments').sort({ entryDate: -1, _id: -1 }));
  } catch (error) {
    next(error);
  }
});

const CASH = {
  debit: { category: 'supplier payment', text: 'Payment to' },
  credit: { category: 'received from supplier', text: 'Received from' },
};

async function createEntry(req, session) {
  const { vendorId, type, withMoney } = req.body;
  if (!['debit', 'credit'].includes(type)) throw badRequest('Choose debit or credit');
  const amount = money(positiveNumber(req.body.amount, 'Amount'));
  const isPayment = withMoney && type === 'debit';
  const description = String(req.body.description || '').trim() || (isPayment ? 'Payment' : '');
  if (!description) throw badRequest('Say what this is for');
  const entryDate = dateOr(req.body.entryDate, new Date());

  if (!vendorId) throw badRequest('Select a supplier');
  const vendor = await Vendor.findOne(withTenantFilter(req, { _id: vendorId })).session(session);
  if (!vendor) throw notFound('Supplier not found');
  assertNotDeleted(vendor);

  const entry = new SupplierEntry({
    organization: vendor.organization,
    vendor: vendor._id,
    supplier: vendor.name,
    type,
    amount,
    description,
    entryDate,
    addedBy: actorName(req),
    remainingAmount: type === 'credit' ? amount : 0,
    clientRequestId: readClientRequestId(req),
  });

  if (withMoney) {
    entry.method = readMethod(req);
    entry.ledgerEntry = await addCashEntry({
      req,
      session,
      type,
      category: CASH[type].category,
      amount,
      entryDate,
      description: `${CASH[type].text} ${vendor.name}${description === 'Payment' ? '' : `: ${description}`}`,
      linkedVendor: vendor._id,
    });
  }
  await entry.save({ session });

  // Added to the advance first, so it clears what we owe the same way an advance does.
  if (type === 'debit') await returnAdvance({ record: entry, amount, session });
  await settleSuppliers(vendor.organization, session, entryDate);
  return SupplierEntry.findById(entry._id).session(session);
}

const describe = ({ supplier, type, amount }) => ({ supplier, type, amount });

// POST /api/supplier-entries {vendorId, type, amount, description, entryDate?, withMoney?, method?, clientRequestId?}
router.post('/', async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { doc: entry, created } = await createOnce(SupplierEntry, organization, readClientRequestId(req), () =>
      withTransaction((session) => createEntry(req, session))
    );
    if (created) await logActivity(req, 'SUPPLIER_ENTRY_CREATE', 'SupplierEntry', entry._id, describe(entry));
    res.status(created ? 201 : 200).json(entry);
  } catch (error) {
    next(error);
  }
});

async function voidEntry(req, session) {
  const entry = await SupplierEntry.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
  if (!entry) throw notFound('Entry not found');
  if (entry.status === 'void') throw badRequest('This entry has already been cancelled');

  await voidCashEntries({ req, session, ids: [entry.ledgerEntry] });
  entry.set({ status: 'void', ...voidDetails(req) });
  await entry.save({ session });

  if (entry.type === 'debit') await takeBackAdvance({ entry, session });
  else await returnAdvance({ record: entry, amount: advanceUsedOn(entry), session });
  await settleSuppliers(entry.organization, session);
  return entry;
}

router.post('/:id/void', async (req, res, next) => {
  try {
    const entry = await withTransaction((session) => voidEntry(req, session));
    await logActivity(req, 'SUPPLIER_ENTRY_VOID', 'SupplierEntry', entry._id, describe(entry));
    res.json({ message: 'Entry cancelled', entry });
  } catch (error) {
    next(error);
  }
});

export default router;
