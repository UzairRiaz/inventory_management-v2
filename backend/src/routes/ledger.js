import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { LedgerEntry } from '../models/LedgerEntry.js';
import { Item } from '../models/Item.js';
import { expenseFilter } from '../utils/accounts.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted } from '../utils/deleted.js';
import { badRequest, notFound } from '../utils/errors.js';
import { findAutomaticEntries } from '../utils/ledger.js';
import { METHODS, readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { containsText, readPaging } from '../utils/paging.js';
import { dateOr, dateRange, money, positiveNumber } from '../utils/values.js';
import { ACTIVE, voidDetails } from '../utils/void.js';

const router = Router();

router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager'));

function listFilter(req) {
  const { q, type, filter, method, kind } = req.query;
  const entryDate = dateRange(req.query);
  const text = containsText(q);
  return withTenantFilter(req, {
    ...(filter === 'void' ? { status: 'void' } : ACTIVE),
    ...(entryDate && { entryDate }),
    ...(['credit', 'debit'].includes(type) && { type }),
    ...(METHODS.includes(method) && { method }),
    ...(method === 'none' && { method: null }),
    ...(kind && expenseFilter(kind)),
    ...(text && { $or: [{ description: text }, { category: text }] }),
  });
}

// GET /api/ledger?from&to&q&type=credit|debit&method=cash|bank|wallet|none&kind&filter=void&limit&page
// `kind` finds typed expenses of that kind, or `none` for those without one.
// `automatic` rows come from a sale, payment or purchase and cannot be changed here.
router.get('/', async (req, res, next) => {
  try {
    const paging = readPaging(req.query);
    const query = LedgerEntry.find(listFilter(req))
      .populate('createdBy', 'name email role')
      .populate('item', 'name sku sellingPrice manufacturingPrice')
      .sort({ entryDate: -1, _id: -1 })
      .lean();
    if (paging) query.skip(paging.skip).limit(paging.limit + 1);

    const found = await query;
    const rows = paging ? found.slice(0, paging.limit) : found;
    const automatic = await findAutomaticEntries(req.tenant.organizationId, rows);
    const entries = rows.map((row) => ({ ...row, automatic: automatic.has(String(row._id)) }));

    res.json(paging ? { items: entries, page: paging.page, hasMore: found.length > paging.limit } : entries);
  } catch (error) {
    next(error);
  }
});

// GET /api/ledger/profit/summary?from&to — money in, money out and the difference, also per way of payment
router.get('/profit/summary', async (req, res, next) => {
  try {
    const amountOf = (type) => ({ $sum: { $cond: [{ $eq: ['$type', type] }, '$amount', 0] } });
    const groups = await LedgerEntry.aggregate([
      { $match: listFilter(req) },
      { $group: { _id: { $ifNull: ['$method', 'none'] }, in: amountOf('credit'), out: amountOf('debit'), entries: { $sum: 1 } } },
    ]);
    const total = (key) => money(groups.reduce((sum, group) => sum + group[key], 0));

    res.json({
      creditTotal: total('in'),
      debitTotal: total('out'),
      totalEntries: total('entries'),
      profit: money(total('in') - total('out')),
      methods: [...METHODS, 'none']
        .map((method) => groups.find((group) => group._id === method))
        .filter(Boolean)
        .map((group) => ({ method: group._id, in: money(group.in), out: money(group.out) })),
    });
  } catch (error) {
    next(error);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const { type, itemId, linkedSale, category } = req.body;
    if (!['credit', 'debit'].includes(type)) throw badRequest('Choose money in or money out');

    const payload = {
      organization: new mongoose.Types.ObjectId(req.tenant.organizationId),
      createdBy: new mongoose.Types.ObjectId(req.auth.sub),
      entryDate: dateOr(req.body.entryDate, new Date()),
      description: String(req.body.description || '').trim(),
      amount: req.body.amount,
      type,
      category: category || undefined,
      linkedSale: linkedSale || undefined,
      source: 'manual',
      method: readMethod(req),
      clientRequestId: readClientRequestId(req),
    };

    if (itemId) {
      const item = await Item.findOne(withTenantFilter(req, { _id: itemId }));
      if (!item) throw notFound('Item not found');
      assertNotDeleted(item);
      payload.item = item._id;
      payload.quantity = Number(req.body.quantity || 1);
      payload.unitPrice = Number(req.body.unitPrice ?? item.sellingPrice ?? 0);
      payload.amount = payload.amount || payload.quantity * payload.unitPrice;
      payload.description = payload.description || `Ledger entry for item ${item.name}`;
    }

    payload.amount = money(positiveNumber(payload.amount, 'Amount'));
    payload.description = payload.description || payload.category;
    if (!payload.description) throw badRequest('Enter a description');

    const { doc: entry, created } = await createOnce(
      LedgerEntry,
      payload.organization,
      payload.clientRequestId,
      () => LedgerEntry.create(payload)
    );

    if (created) {
      await logActivity(req, 'LEDGER_CREATE', 'LedgerEntry', entry._id, { amount: entry.amount, type: entry.type });
    }
    res.status(created ? 201 : 200).json(entry);
  } catch (error) {
    next(error);
  }
});

/** Loads an entry that was typed in by hand. The others follow the record they came from. */
async function findManualEntry(req) {
  const entry = await LedgerEntry.findOne(withTenantFilter(req, { _id: req.params.id }));
  if (!entry) throw notFound('Cash book entry not found');
  if (entry.status === 'void') throw badRequest('This entry has been cancelled');
  const automatic = await findAutomaticEntries(req.tenant.organizationId, [entry]);
  if (automatic.size > 0) {
    throw badRequest('This entry comes from a sale, payment or purchase. Change or cancel that record instead.');
  }
  return entry;
}

router.put('/:id', async (req, res, next) => {
  try {
    const { description, amount, type, category, entryDate, method } = req.body;
    const entry = await findManualEntry(req);
    entry.set({
      entryDate: dateOr(entryDate, entry.entryDate),
      ...(description !== undefined && { description }),
      ...(amount !== undefined && { amount: money(positiveNumber(amount, 'Amount')) }),
      ...(type !== undefined && { type }),
      ...(category !== undefined && { category }),
      ...(method !== undefined && { method: readMethod(req) }),
    });
    await entry.save();

    await logActivity(req, 'LEDGER_UPDATE', 'LedgerEntry', entry._id);
    res.json(entry);
  } catch (error) {
    next(error);
  }
});

const handleVoid = async (req, res, next) => {
  try {
    const entry = await findManualEntry(req);
    entry.set({ status: 'void', ...voidDetails(req) });
    await entry.save();

    await logActivity(req, 'LEDGER_VOID', 'LedgerEntry', entry._id, { amount: entry.amount, type: entry.type });
    res.json({ message: 'Entry cancelled', entry });
  } catch (error) {
    next(error);
  }
};

// DELETE is kept for earlier versions of the web app. Both void the entry.
router.post('/:id/void', requireRoles('admin'), handleVoid);
router.delete('/:id', requireRoles('admin'), handleVoid);

export default router;
