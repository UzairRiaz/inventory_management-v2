// Adds cash book entries for old payments that never had one.
//
//   node --env-file=<env file> scripts/backfill-ledger.js [--remote]
//       Dry run. Changes nothing, shows what would be added, and writes possible
//       duplicates to ledger-duplicates.json (or --decisions=<file>).
//
//   node --env-file=<env file> scripts/backfill-ledger.js [--remote] --apply [--decisions=<file>]
//       Writes the entries. Refuses while any possible duplicate has no decision.
//
// A possible duplicate is a payment whose amount someone may already have typed into the
// cash book by hand. For each one set "decision" in the file to:
//   "link"  same money: connect the payment to the typed entry and add nothing
//   "add"   different money: add a new entry
//
// Every version of the app stored a link on a payment when it created its entry, so a
// payment without a link was never recorded. The exception is a payment made from a
// customer's advance or a supplier's account, which was recorded when the money moved. Added entries have source "backfill".
// Running it again changes nothing.
import fs from 'node:fs';
import mongoose from 'mongoose';
import { connectForScript } from './lib/connect.js';

const DAY = 24 * 60 * 60 * 1000;
const MAX_DAYS_APART = 3;

const apply = process.argv.includes('--apply');
const decisionsFile =
  process.argv.find((arg) => arg.startsWith('--decisions='))?.slice('--decisions='.length) || 'ledger-duplicates.json';

const db = await connectForScript();
const round = (value) => Math.round(Number(value || 0) * 100) / 100;
const active = { status: { $ne: 'void' } };
const sumPayments = (doc) => round((doc.payments || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0));

/** Every active payment, with the entry it should have. */
async function loadPayments(organization) {
  const scope = { organization, ...active };
  const [sales, purchases, customerPayments, items] = await Promise.all([
    db.collection('sales').find(scope).toArray(),
    db.collection('purchases').find(scope).toArray(),
    db.collection('customerpayments').find(scope).toArray(),
    db.collection('items').find({ organization }).project({ name: 1 }).toArray(),
  ]);
  const itemNames = new Map(items.map((item) => [String(item._id), item.name]));

  const payments = [];
  for (const sale of sales) {
    for (const payment of sale.payments || []) {
      const atSale = payment.note === 'Full payment at sale' || payment.note === 'Initial partial payment';
      payments.push({
        collection: 'sales',
        parent: sale._id,
        payment,
        fallbackDate: sale.soldAt,
        entry: {
          type: 'credit',
          category: atSale ? 'sale' : 'customer payment',
          description: `${atSale ? 'Payment at sale' : 'Payment received'} from ${sale.customerName}`,
          linkedSale: sale._id,
        },
      });
    }
  }
  for (const purchase of purchases) {
    const name = itemNames.get(String(purchase.item)) || 'item';
    const supplier = purchase.supplier ? ` to ${purchase.supplier}` : '';
    for (const payment of purchase.payments || []) {
      const atPurchase = payment.note === 'Full payment at purchase';
      payments.push({
        collection: 'purchases',
        parent: purchase._id,
        payment,
        fallbackDate: purchase.purchasedAt,
        entry: {
          type: 'debit',
          category: atPurchase ? 'purchase' : 'supplier payment',
          description: `${atPurchase ? 'Purchase of' : 'Payment for'} ${name}${supplier}`,
          linkedPurchase: purchase._id,
        },
      });
    }
  }
  for (const payment of customerPayments) {
    payments.push({
      collection: 'customerpayments',
      parent: payment._id,
      payment,
      fallbackDate: payment.createdAt,
      entry: {
        type: 'credit',
        category: 'customer payment',
        description: `Opening balance payment from ${payment.customerName}`,
      },
    });
  }
  return { payments, sales, purchases };
}

/** Pairs a missing entry with the closest unused hand-typed entry for the same money. */
function findTypedEntry(row, typed, used) {
  const candidates = typed
    .filter((entry) => !used.has(String(entry._id)))
    .filter((entry) => entry.type === row.entry.type && round(entry.amount) === row.amount)
    .map((entry) => ({ entry, apart: Math.abs(entry.entryDate - row.date) }))
    .filter(({ apart }) => apart <= MAX_DAYS_APART * DAY)
    .sort((a, b) => a.apart - b.apart);
  if (candidates.length > 0) used.add(String(candidates[0].entry._id));
  return candidates[0]?.entry;
}

const linkFilter = ({ collection, parent, payment }) =>
  collection === 'customerpayments'
    ? [{ _id: parent, ledgerEntry: null }, 'ledgerEntry']
    : [{ _id: parent, payments: { $elemMatch: { _id: payment._id, ledgerEntry: null } } }, 'payments.$.ledgerEntry'];

/** Adds one entry (or uses a typed one) and links the payment to it, or does neither. */
async function save(row, organization, typedEntryId) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      let entryId = typedEntryId;
      if (!entryId) {
        const now = new Date();
        const { insertedId } = await db.collection('ledgerentries').insertOne(
          {
            organization,
            ...row.entry,
            amount: row.amount,
            entryDate: row.date,
            source: 'backfill',
            status: 'active',
            clientRequestId: `backfill:${row.payment._id}`,
            createdAt: now,
            updatedAt: now,
          },
          { session }
        );
        entryId = insertedId;
      }
      const [filter, field] = linkFilter(row);
      const { modifiedCount } = await db
        .collection(row.collection)
        .updateOne(filter, { $set: { [field]: entryId } }, { session });
      if (modifiedCount !== 1) throw new Error(`Payment ${row.payment._id} changed while the script was running`);
    });
  } finally {
    await session.endSession();
  }
}

const saved = fs.existsSync(decisionsFile) ? JSON.parse(fs.readFileSync(decisionsFile, 'utf8')) : [];
const decisions = new Map(saved.map((row) => [row.paymentId, row]));

const report = [];
const duplicates = [];
const plans = [];

for (const organization of await db.collection('organizations').find().sort({ code: 1 }).toArray()) {
  const { payments, sales, purchases } = await loadPayments(organization._id);
  const entries = await db.collection('ledgerentries').find({ organization: organization._id }).toArray();
  const entryById = new Map(entries.map((entry) => [String(entry._id), entry]));

  const linkedIds = new Set(payments.map(({ payment }) => payment.ledgerEntry).filter(Boolean).map(String));
  const typed = entries.filter(
    (entry) => entry.status !== 'void' && !['auto', 'backfill'].includes(entry.source) && !linkedIds.has(String(entry._id))
  );

  const missing = payments
    .filter(({ payment }) => !payment.ledgerEntry && !payment.fromAdvance && round(payment.amount) > 0)
    .map((row) => ({ ...row, amount: round(row.payment.amount), date: row.payment.paidAt || row.fallbackDate }))
    .sort((a, b) => a.date - b.date);

  const used = new Set();
  for (const row of missing) {
    const typedEntry = findTypedEntry(row, typed, used);
    if (typedEntry) {
      const paymentId = String(row.payment._id);
      duplicates.push({
        paymentId,
        typedEntryId: String(typedEntry._id),
        organization: organization.code,
        type: row.entry.type === 'credit' ? 'money in' : 'money out',
        amount: row.amount,
        payment: { date: row.date, description: row.entry.description },
        typedEntry: { date: typedEntry.entryDate, description: typedEntry.description },
        // A decision only holds for the pair of records it was made about.
        decision: decisions.get(paymentId)?.typedEntryId === String(typedEntry._id) ? decisions.get(paymentId).decision : null,
      });
      row.typedEntry = typedEntry;
    }
    plans.push({ row, organization: organization._id });
  }

  const total = (type) => round(missing.filter((r) => r.entry.type === type).reduce((sum, r) => sum + r.amount, 0));
  report.push({
    organization: organization.code,
    paymentsWithoutEntry: missing.length,
    moneyIn: total('credit'),
    moneyOut: total('debit'),
    possibleDuplicates: missing.filter((row) => row.typedEntry).length,
    // Reported only. These need a person to look at them.
    entryDeletedByAdmin: payments
      .filter(({ payment }) => payment.ledgerEntry && !entryById.has(String(payment.ledgerEntry)))
      .map(({ entry, payment }) => ({ description: entry.description, amount: payment.amount, date: payment.paidAt })),
    amountDiffersFromEntry: payments
      .filter(({ payment }) => !payment.receipt && entryById.has(String(payment.ledgerEntry)))
      .map(({ entry, payment }) => ({ entry, payment, booked: entryById.get(String(payment.ledgerEntry)) }))
      .filter(({ payment, booked }) => round(payment.amount) !== round(booked.amount))
      .map(({ entry, payment, booked }) => ({ description: entry.description, payment: payment.amount, cashBook: booked.amount })),
    paidDiffersFromPayments: [
      ...sales
        .filter((sale) => round(sale.amountPaid) !== sumPayments(sale))
        .map((sale) => ({ sale: String(sale._id), customer: sale.customerName, paid: sale.amountPaid, payments: sumPayments(sale) })),
      ...purchases
        .filter((purchase) => round(purchase.paidAmount) !== sumPayments(purchase))
        .map((purchase) => ({ purchase: String(purchase._id), paid: purchase.paidAmount, payments: sumPayments(purchase) })),
    ],
  });
}

console.log(JSON.stringify(report, null, 2));

if (!apply) {
  if (duplicates.length > 0) {
    fs.writeFileSync(decisionsFile, `${JSON.stringify(duplicates, null, 2)}\n`);
    console.error(`${duplicates.length} possible duplicate(s) written to ${decisionsFile}. Set "decision" on each.`);
  }
  console.error(`Dry run: ${plans.length} payment(s) have no cash book entry. Nothing was changed.`);
} else {
  const undecided = duplicates.filter((row) => !['link', 'add'].includes(row.decision));
  if (undecided.length > 0) {
    console.error(`${undecided.length} possible duplicate(s) have no decision. Nothing was changed.`);
    console.error('Run without --apply, then set "decision" on each row of the file.');
    process.exitCode = 1;
  } else {
    let added = 0;
    let linked = 0;
    for (const { row, organization } of plans) {
      const link = row.typedEntry && decisions.get(String(row.payment._id)).decision === 'link';
      await save(row, organization, link ? row.typedEntry._id : undefined);
      if (link) linked += 1;
      else added += 1;
    }
    console.error(`Added ${added} entries and linked ${linked} payment(s) to entries that were typed in by hand.`);
  }
}
await mongoose.disconnect();
