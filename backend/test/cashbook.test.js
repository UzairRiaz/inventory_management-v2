import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import mongoose from 'mongoose';
import { createShop, useApi } from './helpers.js';

const api = useApi();
const run = promisify(execFile);

let folder;
before(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cashbook-'));
});
after(() => fs.rm(folder, { recursive: true, force: true }));

const script = (name, ...args) =>
  run(process.execPath, [`scripts/${name}`, ...args], { env: process.env }).then(
    ({ stdout, stderr }) => ({ code: 0, out: JSON.parse(stdout), log: stderr }),
    (error) => ({ code: error.code, log: error.stderr })
  );

const buy = (shop, body = {}) =>
  shop.admin.post('/purchases', {
    warehouseId: shop.warehouse._id,
    itemId: shop.item._id,
    quantity: 10,
    unitPrice: 70,
    ...body,
  });

test('every movement of money reaches the cash book, and voids leave it', async () => {
  const shop = await createShop(api);
  const summary = async () => {
    const { body } = await shop.admin.get('/ledger/profit/summary');
    return [body.creditTotal, body.debitTotal, body.profit];
  };

  await shop.sell({ paymentType: 'credit', amountPaid: 120 });
  const { body: cash } = await buy(shop);
  const { body: credit } = await buy(shop, { paymentType: 'credit', supplier: 'Mills' });
  assert.deepEqual(await summary(), [120, 700, -580]);

  const { body: paid } = await shop.admin.post(`/purchases/${credit._id}/payments`, { amount: 250 });
  assert.deepEqual(await summary(), [120, 950, -830]);

  await shop.admin.post(`/purchases/${credit._id}/payments/${paid.payments[0]._id}/void`);
  await shop.admin.post(`/purchases/${cash._id}/void`, { reason: 'Returned' });
  assert.deepEqual(await summary(), [120, 0, 120]);
  assert.equal((await shop.admin.get('/purchases?filter=void')).body[0].voidReason, 'Returned');
});

test('automatic entries cannot be changed in the cash book, typed ones can', async () => {
  const shop = await createShop(api);
  await shop.sell();
  const [automatic] = await shop.ledger();
  assert.equal((await shop.admin.put(`/ledger/${automatic._id}`, { amount: 1 })).status, 400);
  assert.equal((await shop.admin.delete(`/ledger/${automatic._id}`)).status, 400);

  // Entries saved before `source` existed are recognised by the payment linked to them.
  await mongoose.models.LedgerEntry.updateOne({ _id: automatic._id }, { $unset: { source: 1 } });
  assert.equal((await shop.ledger())[0].automatic, true);
  assert.equal((await shop.admin.put(`/ledger/${automatic._id}`, { amount: 1 })).status, 400);

  assert.equal((await shop.admin.post('/ledger', { type: 'debit', amount: 0, description: 'Rent' })).status, 400);
  const { body: rent } = await shop.manager.post('/ledger', { type: 'debit', amount: 90, category: 'Rent' });
  assert.equal(rent.description, 'Rent');
  assert.equal((await shop.manager.delete(`/ledger/${rent._id}`)).status, 403);
  assert.equal((await shop.admin.delete(`/ledger/${rent._id}`)).status, 200);
  assert.equal((await shop.ledger()).length, 1);
});

test('staff never receive cost prices, profit, purchases or the cash book', async () => {
  const shop = await createShop(api);
  const created = await shop.sell({ paymentType: 'credit' }, shop.staff);
  await buy(shop);

  for (const url of ['/purchases', '/purchases/summary', '/purchases/suppliers', '/ledger', '/ledger/profit/summary', '/sales/profit/summary', '/activity']) {
    assert.equal((await shop.staff.get(url)).status, 403, url);
  }

  const readable = ['/items', '/stock', '/stock/movements', '/sales', '/sales?limit=5', '/sales/credits/outstanding', '/dashboard', '/receipts'];
  const responses = [created, ...(await Promise.all(readable.map((url) => shop.staff.get(url))))];
  responses.push(await shop.staff.get(`/customers/${shop.customer._id}/account`));
  for (const response of responses) {
    assert.ok(response.status < 300);
    assert.doesNotMatch(JSON.stringify(response.body), /manufacturing|profit/i);
  }
  assert.match(JSON.stringify((await shop.manager.get('/items')).body), /manufacturingPrice/);
});

test('the dashboard adds up, and warns about low stock', async () => {
  const shop = await createShop(api);
  await shop.admin.put(`/items/${shop.item._id}`, { reorderLevel: 45 });
  assert.equal((await shop.admin.get('/dashboard')).body.lowStock.length, 0);

  await shop.sell();
  await shop.sell({ paymentType: 'credit', amountPaid: 100 });
  await buy(shop, { paymentType: 'credit', quantity: 1 });
  await shop.staff.post('/stock/requests', { warehouseId: shop.warehouse._id, itemId: shop.item._id, type: 'OUT', quantity: 1 });

  const { body } = await shop.admin.get('/dashboard');
  assert.deepEqual(body.toReceive, { total: 900, customers: 1 });
  assert.deepEqual(body.toPay, { total: 70, purchases: 1 });
  assert.deepEqual(body.today, { sales: 1000, salesCount: 2, cashIn: 600 });
  assert.deepEqual(body.lowStock.map((item) => [item.name, item.quantity]), [['Towel', 41]]);
  assert.equal(body.pendingRequests, 1);
  assert.equal((await shop.staff.get('/dashboard')).body.toPay, undefined);

  await shop.admin.put(`/items/${shop.item._id}`, { reorderLevel: '' });
  assert.equal((await shop.admin.get('/dashboard')).body.lowStock.length, 0);
});

test('suppliers show what is owed, matching old purchases by name', async () => {
  const shop = await createShop(api);
  const { body: vendor } = await shop.admin.post('/vendors', { name: 'Al-Noor Mills' });
  await buy(shop, { paymentType: 'credit', vendorId: vendor._id });
  await buy(shop, { paymentType: 'credit', supplier: 'al-noor mills' });
  await buy(shop, { paymentType: 'credit', supplier: 'Corner Shop', quantity: 1 });

  const { body } = await shop.admin.get('/purchases/suppliers');
  assert.deepEqual(body.map((row) => [row.name, row.owed, row.purchases]), [['Al-Noor Mills', 1400, 2], ['Corner Shop', 70, 1]]);
  const mine = await shop.admin.get(`/purchases?vendorId=${vendor._id}&supplier=Al-Noor%20Mills&limit=10`);
  assert.equal(mine.body.items.length, 2);
});

test('stock history explains every quantity', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();
  await shop.admin.put(`/sales/${sale._id}`, { items: [{ itemId: shop.item._id, quantity: 8 }] });
  await shop.admin.post(`/sales/${sale._id}/void`);
  const { items } = (await shop.staff.get(`/stock/movements?itemId=${shop.item._id}`)).body;
  assert.deepEqual(items.map((row) => [row.reason, row.delta, row.balance]), [
    ['sale_void', 8, 50],
    ['sale_edit', -3, 42],
    ['sale', -5, 45],
    ['adjustment', 50, 50],
  ]);
});

test('the scripts complete old records once and touch nothing else', async () => {
  const shop = await createShop(api);
  const { Sale, Purchase, LedgerEntry, StockMovement } = mongoose.models;
  const organization = new mongoose.Types.ObjectId(shop.organization._id);
  const day = (n) => `2026-04-${String(n).padStart(2, '0')}T08:00:00Z`;

  // Rebuild what older versions left behind: payments and stock with no entries.
  await shop.sell({ paymentType: 'credit', amountPaid: 120, soldAt: day(1) });
  await buy(shop, { purchasedAt: day(2) });
  await buy(shop, { purchasedAt: day(10), quantity: 2 });
  await LedgerEntry.deleteMany({ organization });
  await Sale.updateMany({ organization }, { $unset: { 'payments.$[].ledgerEntry': 1, status: 1 } });
  await Purchase.updateMany({ organization }, { $unset: { 'payments.$[].ledgerEntry': 1, status: 1 } });
  await StockMovement.deleteMany({ organization });

  // Someone typed the first purchase in by hand, a day later.
  await shop.admin.post('/ledger', { type: 'debit', amount: 700, description: 'Towels', entryDate: day(3) });
  // An admin deleted this one on purpose. It must not come back.
  await shop.sell({ soldAt: day(5) });
  await LedgerEntry.deleteOne({ organization, type: 'credit' });
  await StockMovement.deleteMany({ organization });

  const decisions = path.join(folder, 'duplicates.json');
  const backfill = (...args) => script('backfill-ledger.js', `--decisions=${decisions}`, ...args);
  const mine = ({ out }) => out.find((row) => row.organization === shop.code);

  const dry = mine(await backfill());
  assert.deepEqual([dry.paymentsWithoutEntry, dry.moneyIn, dry.moneyOut, dry.possibleDuplicates], [3, 120, 840, 1]);
  assert.equal(dry.entryDeletedByAdmin.length, 1);
  assert.equal(await LedgerEntry.countDocuments({ organization }), 1);

  const refused = await backfill('--apply');
  assert.equal(refused.code, 1);
  assert.equal(await LedgerEntry.countDocuments({ organization }), 1);

  const rows = JSON.parse(await fs.readFile(decisions, 'utf8'));
  await fs.writeFile(decisions, JSON.stringify(rows.map((row) => ({ ...row, decision: 'link' }))));
  assert.equal((await backfill('--apply')).code, 0);

  const book = await shop.ledger();
  assert.deepEqual(book.map((e) => [e.amount, e.type, e.source, e.automatic]), [
    [140, 'debit', 'backfill', true],
    [700, 'debit', 'manual', true],
    [120, 'credit', 'backfill', true],
  ]);
  assert.equal(mine(await backfill('--apply')).paymentsWithoutEntry, 0);
  assert.equal(await LedgerEntry.countDocuments({ organization }), 3);

  const before = await shop.stockOf();
  await script('start-stock-history.js', '--apply');
  await shop.sell({ items: [{ itemId: shop.item._id, quantity: 1 }] });
  assert.equal((await script('start-stock-history.js', '--apply')).out.added, 0);
  assert.equal(await shop.stockOf(), before - 1);
  const { items } = (await shop.admin.get('/stock/movements')).body;
  assert.deepEqual(items.map((row) => [row.reason, row.balance]), [['sale', before - 1], ['opening', before]]);
});
