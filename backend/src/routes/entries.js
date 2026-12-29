import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, requireRoles } from '../middleware/auth.js';
import { requireTenant, withTenantFilter } from '../middleware/tenant.js';
import { AccountEntry } from '../models/AccountEntry.js';
import { Customer } from '../models/Customer.js';
import { logActivity } from '../utils/activity.js';
import { assertNotDeleted } from '../utils/deleted.js';
import { advanceUsedOn, returnAdvance, takeBackAdvance, useAdvance } from '../utils/dues.js';
import { badRequest, notFound } from '../utils/errors.js';
import { addCashEntry, voidCashEntries } from '../utils/ledger.js';
import { readMethod } from '../utils/method.js';
import { createOnce, readClientRequestId } from '../utils/once.js';
import { withTransaction } from '../utils/transaction.js';
import { dateOr, money, positiveNumber } from '../utils/values.js';
import { actorName, voidDetails } from '../utils/void.js';

const router = Router();

// Staff see entries in the customer's account, but only a manager can change what is owed.
router.use(requireAuth);
router.use(requireTenant);
router.use(requireRoles('admin', 'manager'));

async function findCustomer(req, id, session) {
  if (!id) throw badRequest('Select a customer');
  const customer = await Customer.findOne(withTenantFilter(req, { _id: id })).session(session);
  if (!customer) throw notFound('Customer not found');
  return customer;
}

async function createEntry(req, session) {
  const { type, moneyGiven } = req.body;
  if (!['debit', 'credit'].includes(type)) throw badRequest('Choose debit or credit');
  if (moneyGiven && type === 'credit') throw badRequest('Only a debit can be money given to the customer');
  const amount = money(positiveNumber(req.body.amount, 'Amount'));
  const description = String(req.body.description || '').trim();
  if (!description) throw badRequest('Say what this is for');
  const entryDate = dateOr(req.body.entryDate, new Date());

  const customer = await findCustomer(req, req.body.customerId, session);
  assertNotDeleted(customer);

  const entry = new AccountEntry({
    organization: customer.organization,
    customer: customer._id,
    customerName: customer.name,
    type,
    amount,
    description,
    entryDate,
    addedBy: actorName(req),
    remainingAmount: type === 'debit' ? amount : 0,
    clientRequestId: readClientRequestId(req),
  });

  if (moneyGiven) {
    entry.method = readMethod(req);
    entry.ledgerEntry = await addCashEntry({
      req,
      session,
      type: 'debit',
      category: 'given to customer',
      amount,
      entryDate,
      description: `Given to ${customer.name}: ${description}`,
      linkedCustomer: customer._id,
    });
  }
  await entry.save({ session });

  // Added to the advance first, so it clears what is owed the same way an advance does.
  if (type === 'credit') await returnAdvance({ record: entry, amount, session });
  await useAdvance({ organization: customer.organization, customerId: customer._id, session, paidAt: entryDate });
  return AccountEntry.findById(entry._id).session(session);
}

const describe = ({ customerName, type, amount }) => ({ customerName, type, amount });

// POST /api/entries {customerId, type, amount, description, entryDate?, moneyGiven?, method?, clientRequestId?}
router.post('/', async (req, res, next) => {
  try {
    const organization = new mongoose.Types.ObjectId(req.tenant.organizationId);
    const { doc: entry, created } = await createOnce(AccountEntry, organization, readClientRequestId(req), () =>
      withTransaction((session) => createEntry(req, session))
    );
    if (created) await logActivity(req, 'ACCOUNT_ENTRY_CREATE', 'AccountEntry', entry._id, describe(entry));
    res.status(created ? 201 : 200).json(entry);
  } catch (error) {
    next(error);
  }
});

async function voidEntry(req, session) {
  const entry = await AccountEntry.findOne(withTenantFilter(req, { _id: req.params.id })).session(session);
  if (!entry) throw notFound('Entry not found');
  if (entry.status === 'void') throw badRequest('This entry has already been cancelled');
  if (entry.payments.some((payment) => payment.receipt)) {
    throw badRequest('A customer payment covers this entry. Cancel that payment first, then cancel the entry.');
  }

  const { organization, customer: customerId } = entry;
  await voidCashEntries({ req, session, ids: [entry.ledgerEntry] });
  const fromAdvance = advanceUsedOn(entry);
  entry.set({ status: 'void', ...voidDetails(req) });
  await entry.save({ session });

  if (entry.type === 'credit') await takeBackAdvance({ req, organization, customerId, amount: entry.amount, session });
  else await returnAdvance({ record: entry, amount: fromAdvance, session });
  await useAdvance({ organization, customerId, session });
  return entry;
}

router.post('/:id/void', async (req, res, next) => {
  try {
    const entry = await withTransaction((session) => voidEntry(req, session));
    await logActivity(req, 'ACCOUNT_ENTRY_VOID', 'AccountEntry', entry._id, describe(entry));
    res.json({ message: 'Entry cancelled', entry });
  } catch (error) {
    next(error);
  }
});

export default router;
