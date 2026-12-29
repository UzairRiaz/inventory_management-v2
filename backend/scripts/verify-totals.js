// Prints the figures that must not change during a release. Read-only.
//
//   node --env-file=<env file> scripts/verify-totals.js [--remote] > before.json
//   ...release...
//   node --env-file=<env file> scripts/verify-totals.js [--remote] > after.json
//   diff before.json after.json
import mongoose from 'mongoose';
import { connectForScript } from './lib/connect.js';

const db = await connectForScript();
const round = (value) => Math.round(Number(value || 0) * 100) / 100;
const active = { status: { $ne: 'void' } };

async function totals(collection, match, fields) {
  const group = { _id: null, count: { $sum: 1 } };
  for (const [name, expression] of Object.entries(fields)) group[name] = { $sum: expression };
  const [row] = await db.collection(collection).aggregate([{ $match: match }, { $group: group }]).toArray();
  return Object.fromEntries(['count', ...Object.keys(fields)].map((name) => [name, round(row?.[name])]));
}

const amountWhere = (field, value) => ({ $cond: [{ $eq: [field, value] }, '$amount', 0] });

const report = { documents: {}, organizations: {} };
const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).sort();
for (const name of collections) report.documents[name] = await db.collection(name).countDocuments();

for (const organization of await db.collection('organizations').find().sort({ code: 1 }).toArray()) {
  const scope = { organization: organization._id };
  const items = await db.collection('items').find(scope).project({ name: 1 }).toArray();
  const names = new Map(items.map((item) => [String(item._id), item.name]));
  const stock = await db
    .collection('stocks')
    .aggregate([{ $match: scope }, { $group: { _id: '$item', quantity: { $sum: '$quantity' } } }])
    .toArray();

  report.organizations[organization.code] = {
    sales: await totals('sales', { ...scope, ...active }, {
      sellingTotal: '$sellingTotal',
      profit: '$profit',
      amountPaid: '$amountPaid',
      remainingAmount: '$remainingAmount',
      paymentsRecorded: { $sum: '$payments.amount' },
    }),
    customers: await totals('customers', scope, { openingBalance: '$openingBalance', advance: '$advance' }),
    accountEntries: await totals('accountentries', { ...scope, ...active }, {
      debit: amountWhere('$type', 'debit'),
      credit: amountWhere('$type', 'credit'),
      remainingAmount: '$remainingAmount',
    }),
    customerPayments: await totals('customerpayments', { ...scope, ...active }, { amount: '$amount' }),
    suppliers: await totals('vendors', scope, { advance: '$advance' }),
    supplierEntries: await totals('supplierentries', { ...scope, ...active }, {
      debit: amountWhere('$type', 'debit'),
      credit: amountWhere('$type', 'credit'),
      remainingAmount: '$remainingAmount',
    }),
    purchases: await totals('purchases', { ...scope, ...active }, {
      totalAmount: '$totalAmount',
      paidAmount: '$paidAmount',
      remainingAmount: '$remainingAmount',
    }),
    ledger: await totals('ledgerentries', { ...scope, ...active }, {
      credit: amountWhere('$type', 'credit'),
      debit: amountWhere('$type', 'debit'),
    }),
    stock: Object.fromEntries(
      stock.map((row) => [names.get(String(row._id)) || String(row._id), round(row.quantity)]).sort()
    ),
  };
}

console.log(JSON.stringify(report, null, 2));
await mongoose.disconnect();
