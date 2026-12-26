import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { createShop, useApi } from './helpers.js';

const api = useApi();

test('a discount lowers the total, the balance and the profit', async () => {
  const shop = await createShop(api);
  const items = [{ itemId: shop.item._id, quantity: 5 }];
  const { status, body: sale } = await shop.sell({ paymentType: 'credit', discount: 30, items });
  assert.equal(status, 201);
  assert.deepEqual([sale.discount, sale.sellingTotal, sale.profit, sale.remainingAmount], [30, 470, 170, 470]);
  assert.equal((await shop.sell({ discount: 501, items })).status, 400);
  assert.equal((await shop.sell({ discount: -1, items })).status, 400);

  // Earlier versions of the app send no discount. Editing must keep it.
  const edit = async (body) => (await shop.admin.put(`/sales/${sale._id}`, body)).body;
  const kept = await edit({ items: [{ itemId: shop.item._id, quantity: 4 }] });
  assert.deepEqual([kept.discount, kept.sellingTotal, kept.remainingAmount], [30, 370, 370]);
  const changed = await edit({ discount: 0 });
  assert.deepEqual([changed.discount, changed.sellingTotal, changed.profit], [0, 400, 160]);

  const { body: summary } = await shop.admin.get('/sales/profit/summary');
  assert.deepEqual([summary.sellingTotal, summary.profit], [400, 160]);
  const seen = JSON.stringify((await shop.staff.get(`/sales/${sale._id}`)).body);
  assert.ok(seen.includes('discount') && !/profit|manufacturing/i.test(seen));
});

test('loose goods can be bought and sold in parts of a unit', async () => {
  const shop = await createShop(api, { stock: 0 });
  const bought = await shop.admin.post('/purchases', { warehouseId: shop.warehouse._id, itemId: shop.item._id, quantity: 0.3, unitPrice: 60 });
  assert.equal(bought.status, 201);
  for (const left of [0.2, 0.1, 0]) {
    const { status, body } = await shop.sell({ items: [{ itemId: shop.item._id, quantity: 0.1 }] });
    assert.deepEqual([status, body.sellingTotal, await shop.stockOf()], [201, 10, left]);
  }
  assert.equal((await shop.sell({ items: [{ itemId: shop.item._id, quantity: 0.1 }] })).status, 400);
});

test('shop details are read by everyone and changed by the admin', async () => {
  const shop = await createShop(api);
  const details = { phone: '042 111', address: 'Main Bazaar', billNote: 'No return without bill' };
  assert.equal((await shop.manager.put('/shop', details)).status, 403);
  assert.equal((await shop.admin.put('/shop', { ...details, name: 'Someone else', code: 'X' })).status, 200);
  const { body } = await shop.staff.get('/shop');
  assert.deepEqual({ ...body, name: 0 }, { ...details, code: shop.code, name: 0 });
  assert.notEqual(body.name, 'Someone else');
});

test('the cash book separates cash, bank and mobile wallets', async () => {
  const shop = await createShop(api);
  await shop.sell({ method: 'bank' });
  await shop.sell();
  await shop.staff.post('/receipts', { customerId: shop.customer._id, amount: 100, method: 'wallet' });
  await shop.admin.post('/ledger', { type: 'debit', amount: 40, category: 'Rent' });
  await mongoose.connection.collection('ledgerentries').insertOne({
    organization: new mongoose.Types.ObjectId(shop.organization._id), type: 'credit', amount: 7, description: 'Old', entryDate: new Date(),
  });
  assert.equal((await shop.sell({ method: 'gold' })).status, 400);

  const { body } = await shop.admin.get('/ledger/profit/summary');
  assert.deepEqual(body.methods, [
    { method: 'cash', in: 500, out: 40 },
    { method: 'bank', in: 500, out: 0 },
    { method: 'wallet', in: 100, out: 0 },
    { method: 'none', in: 7, out: 0 },
  ]);
  assert.deepEqual([body.creditTotal, body.debitTotal], [1107, 40]);
  assert.deepEqual((await shop.admin.get('/ledger?method=bank')).body.map((entry) => entry.amount), [500]);
  assert.deepEqual((await shop.admin.get('/ledger?method=none')).body.map((entry) => entry.amount), [7]);
});

test('a cash sale can be corrected from cash to bank', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();
  const methods = async () => (await shop.admin.get('/ledger')).body.map((entry) => entry.method);
  assert.deepEqual(await methods(), ['cash']);
  const { body: edited } = await shop.admin.put(`/sales/${sale._id}`, { method: 'bank' });
  assert.deepEqual([edited.payments[0].method, await methods()], ['bank', ['bank']]);
  // Earlier versions of the app do not send one, and must not change it.
  await shop.admin.put(`/sales/${sale._id}`, { soldAt: '2026-06-01T08:00:00Z' });
  assert.deepEqual(await methods(), ['bank']);
});

test('the statement keeps each payment with its own sale when times are the same', async () => {
  const shop = await createShop(api);
  const soldAt = '2026-06-01T08:00:00Z';
  for (const quantity of [5, 3]) {
    await shop.sell({ customerId: shop.customer._id, soldAt, items: [{ itemId: shop.item._id, quantity }] });
  }
  const { statement } = (await shop.admin.get(`/customers/${shop.customer._id}/account`)).body;
  assert.deepEqual(statement.lines.map((line) => line.kind), ['sale', 'payment', 'sale', 'payment']);
  assert.deepEqual(statement.lines.filter((line) => line.kind === 'payment').map((line) => line.balance), [500, 500]);
});

test('closing the day compares the drawer with the cash taken since the last count', async () => {
  const shop = await createShop(api);
  const early = (await shop.sell()).body;
  const close = async (body, user = shop.manager) => (await user.post('/closings', body)).body;
  const current = async () => (await shop.manager.get('/closings/current')).body;

  assert.equal((await current()).last, null);
  const first = await close({ counted: 2000, takenOut: 1500 });
  assert.deepEqual([first.expected, first.difference, first.left], [undefined, 0, 500]);

  await shop.sell({}, shop.staff);
  await shop.sell({ method: 'bank' }, shop.staff);
  await shop.admin.post('/ledger', { type: 'debit', amount: 120, category: 'Rent' });
  await shop.sell({ soldAt: '2026-01-01T08:00:00Z' });
  const drawer = await current();
  assert.deepEqual([drawer.cashIn, drawer.cashOut, drawer.expected, drawer.cancelled], [500, 120, 880, 0]);
  assert.deepEqual(drawer.people.map((row) => [row.name, row.cashIn, row.cashOut]), [['Staff', 500, 0], ['Admin', 0, 120]]);

  await shop.admin.post(`/sales/${early._id}/void`, {});
  assert.equal((await current()).cancelled, 500);

  assert.equal((await shop.manager.post('/closings', { counted: 100, takenOut: 101 })).status, 400);
  assert.equal((await shop.manager.post('/closings', {})).status, 400);
  assert.equal((await shop.staff.get('/closings/current')).status, 403);
  const body = { counted: 870, takenOut: 0, clientRequestId: 'close-1' };
  const second = await close(body);
  assert.deepEqual([second.expected, second.difference, second.left], [880, -10, 870]);
  assert.equal((await close(body))._id, second._id);
  assert.deepEqual([(await current()).expected, (await shop.admin.get('/closings')).body.length], [870, 2]);
});
