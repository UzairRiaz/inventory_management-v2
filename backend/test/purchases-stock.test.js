import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShop, useApi } from './helpers.js';

const api = useApi();

const buy = (shop, body = {}) =>
  shop.admin.post('/purchases', { warehouseId: shop.warehouse._id, itemId: shop.item._id, quantity: 10, unitPrice: 70, ...body });

test('a purchase adds stock, updates cost and saves once per tap', async () => {
  const shop = await createShop(api, { stock: 0 });
  const [a, b] = await Promise.all([buy(shop, { clientRequestId: 'x' }), buy(shop, { clientRequestId: 'x' })]);
  assert.equal(a.body._id, b.body._id);
  assert.equal(await shop.stockOf(), 10);
  assert.equal((await shop.admin.get('/items')).body[0].manufacturingPrice, 70);
});

test('a raw material is created once and needs a vendor', async () => {
  const shop = await createShop(api, { stock: 0 });
  const raw = { purchaseCategory: 'raw_material', rawMaterialName: 'Yarn', itemId: undefined };
  assert.equal((await buy(shop, raw)).status, 400);

  const vendor = (await shop.admin.post('/vendors', { name: 'Mill' })).body;
  await buy(shop, { ...raw, vendorId: vendor._id });
  await buy(shop, { ...raw, vendorId: vendor._id });
  const items = (await shop.admin.get('/items?itemType=raw_material')).body;
  assert.equal(items.length, 1);
  assert.equal(await shop.stockOf(items[0]), 20);
});

test('a purchase that was already sold cannot be voided into negative stock', async () => {
  const shop = await createShop(api, { stock: 0 });
  const { body: purchase } = await buy(shop);
  await shop.sell();

  const blocked = await shop.admin.delete(`/purchases/${purchase._id}`);
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.message, /only 5 of the 10 units/);
  assert.equal(await shop.stockOf(), 5);

  await shop.admin.post('/stock/adjust', { warehouseId: shop.warehouse._id, itemId: shop.item._id, type: 'IN', quantity: 5 });
  assert.equal((await shop.admin.delete(`/purchases/${purchase._id}`)).status, 200);
  assert.equal(await shop.stockOf(), 0);
});

test('supplier payments keep the payable correct', async () => {
  const shop = await createShop(api);
  const { body: purchase } = await buy(shop, { paymentType: 'credit' });
  const payable = async () => (await shop.admin.get('/purchases/summary')).body.totalToPay;
  assert.equal(await payable(), 700);

  assert.equal((await shop.admin.post(`/purchases/${purchase._id}/payments`, { amount: 701 })).status, 400);
  const paid = await shop.admin.post(`/purchases/${purchase._id}/payments`, { amount: 300 });
  assert.equal(await payable(), 400);
  await shop.admin.delete(`/purchases/${purchase._id}/payments/${paid.body.payments[0]._id}`);
  assert.equal(await payable(), 700);
});

test('staff cannot change stock directly but can request it', async () => {
  const shop = await createShop(api);
  const change = { warehouseId: shop.warehouse._id, itemId: shop.item._id, type: 'OUT', quantity: 3 };

  assert.equal((await shop.staff.post('/stock/adjust', change)).status, 403);
  const { status, body: request } = await shop.staff.post('/stock/requests', { ...change, reason: 'Damaged' });
  assert.equal(status, 201);
  assert.equal(await shop.stockOf(), 50);

  assert.equal((await shop.staff.post(`/stock/requests/${request._id}/approve`)).status, 403);
  assert.equal((await shop.manager.post(`/stock/requests/${request._id}/approve`)).status, 200);
  assert.equal(await shop.stockOf(), 47);
  assert.equal((await shop.manager.post(`/stock/requests/${request._id}/approve`)).status, 400);
  assert.equal(await shop.stockOf(), 47);
});

test('a rejected request, and one that asks for too much, change nothing', async () => {
  const shop = await createShop(api, { stock: 2 });
  const ask = async (quantity) =>
    (await shop.staff.post('/stock/requests', { warehouseId: shop.warehouse._id, itemId: shop.item._id, type: 'OUT', quantity })).body;

  assert.equal((await shop.admin.post(`/stock/requests/${(await ask(1))._id}/reject`)).body.status, 'rejected');
  const tooMuch = await ask(5);
  assert.equal((await shop.admin.post(`/stock/requests/${tooMuch._id}/approve`)).status, 400);
  assert.equal((await shop.admin.get('/stock/requests?status=pending')).body.length, 1);
  assert.equal(await shop.stockOf(), 2);
});
