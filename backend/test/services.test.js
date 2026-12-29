import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { createShop, useApi } from './helpers.js';

const api = useApi();

const ok = ({ status, body }) => {
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const refused = ({ status, body }, message) => {
  assert.equal(status, 400, JSON.stringify(body));
  assert.match(body.message, message);
};

const addItem = async (shop, body) => ok(await shop.admin.post('/items', body));

/** A shop with 50 towels, and a repair for Rs 300 that costs Rs 100. */
async function shopWithService() {
  const shop = await createShop(api);
  const repair = await addItem(shop, { name: 'Repair', itemType: 'service', sellingPrice: 300, manufacturingPrice: 100 });
  const history = async (item) => (await shop.admin.get(`/stock/movements?itemId=${item._id}`)).body.items.map((row) => [row.reason, row.delta]);
  return { ...shop, repair, history };
}

const line = (item, quantity = 1, more = {}) => ({ itemId: item._id, quantity, ...more });

/** Nothing about stock may ever be saved for a service. */
async function assertNoStock({ repair }) {
  const item = new mongoose.Types.ObjectId(repair._id);
  assert.equal(await mongoose.models.Stock.countDocuments({ item }), 0);
  assert.equal(await mongoose.models.StockMovement.countDocuments({ item }), 0);
}

test('a service is sold with no stock and no warehouse', async () => {
  const shop = await shopWithService();
  const sale = ok(await shop.sell({ warehouseId: undefined, items: [line(shop.repair, 2, { unitSellingPrice: 350 })] }, shop.staff));

  const saved = ok(await shop.admin.get(`/sales/${sale._id}`));
  assert.equal(saved.warehouse, undefined);
  assert.equal(saved.items[0].item.itemType, 'service');
  assert.deepEqual([saved.sellingTotal, saved.profit, saved.remainingAmount], [700, 500, 0]);
  assert.deepEqual((await shop.ledger()).map((entry) => entry.amount), [700]);

  ok(await shop.admin.put(`/sales/${sale._id}`, { items: [line(shop.repair, 3)] }));
  ok(await shop.admin.post(`/sales/${sale._id}/void`));
  await assertNoStock(shop);
});

test('a service can be sold on credit and paid later', async () => {
  const shop = await shopWithService();
  ok(await shop.sell({ warehouseId: undefined, paymentType: 'credit', items: [line(shop.repair)] }));
  ok(await shop.admin.post('/receipts', { customerId: shop.customer._id, amount: 800 }));
  assert.equal(ok(await shop.admin.get(`/customers/${shop.customer._id}/account`)).summary.balance, 0);
});

test('on a bill with both, only the goods move', async () => {
  const shop = await shopWithService();
  const { item, repair } = shop;
  const sale = ok(await shop.sell({ items: [line(item, 5), line(repair, 2)] }));
  assert.equal(sale.warehouse, shop.warehouse._id);
  assert.equal(sale.sellingTotal, 1100);
  assert.equal(await shop.stockOf(), 45);

  ok(await shop.admin.put(`/sales/${sale._id}`, { items: [line(item, 3), line(repair, 9)] }));
  assert.equal(await shop.stockOf(), 47);

  ok(await shop.admin.post(`/sales/${sale._id}/void`));
  assert.equal(await shop.stockOf(), 50);
  assert.deepEqual(await shop.history(item), [['sale_void', 3], ['sale_edit', 2], ['sale', -5], ['adjustment', 50]]);
  await assertNoStock(shop);
});

test('goods always need a warehouse, also when added to a bill of services', async () => {
  const shop = await shopWithService();
  const { item, repair, warehouse, admin } = shop;
  refused(await shop.sell({ warehouseId: undefined }), /^Select a warehouse$/);
  refused(await shop.sell({ warehouseId: undefined, items: [line(item), line(repair)] }), /^Select a warehouse$/);
  assert.equal((await admin.get('/sales')).body.length, 0);

  const { _id } = ok(await shop.sell({ warehouseId: undefined, items: [line(repair)] }));
  const items = [line(repair), line(item, 4)];
  refused(await admin.put(`/sales/${_id}`, { items }), /^Select a warehouse$/);
  assert.equal(ok(await admin.put(`/sales/${_id}`, { items, warehouseId: warehouse._id })).warehouse._id, warehouse._id);
  assert.equal(await shop.stockOf(), 46);

  // The warehouse stays when the goods are taken off again.
  assert.equal(ok(await admin.put(`/sales/${_id}`, { items: [line(repair)] })).warehouse._id, warehouse._id);
  assert.equal(await shop.stockOf(), 50);
});

test('a service cannot be stocked, requested or purchased, and gives no low stock warning', async () => {
  const shop = await shopWithService();
  const { repair, warehouse, admin, staff } = shop;
  const change = { warehouseId: warehouse._id, itemId: repair._id, type: 'IN', quantity: 1 };
  refused(await admin.post('/stock/adjust', change), /^Repair is a service/);
  refused(await staff.post('/stock/requests', change), /^Repair is a service/);

  const purchase = { warehouseId: warehouse._id, quantity: 1, unitPrice: 5 };
  refused(await admin.post('/purchases', { ...purchase, itemId: repair._id }), /^Repair is a service/);
  const vendor = ok(await admin.post('/vendors', { name: 'Mill' }));
  refused(
    await admin.post('/purchases', { ...purchase, purchaseCategory: 'raw_material', rawMaterialName: 'Repair', vendorId: vendor._id }),
    /already exists as a service/
  );
  await assertNoStock(shop);

  assert.equal(ok(await admin.put(`/items/${repair._id}`, { reorderLevel: 5 })).reorderLevel, undefined);
  assert.equal((await addItem(shop, { name: 'Delivery', itemType: 'service', sellingPrice: 50, reorderLevel: 5 })).reorderLevel, undefined);
  assert.equal((await admin.get('/dashboard')).body.lowStock.length, 0);
});

test('an item can become a service, or stop being one, only while it is unused', async () => {
  const shop = await shopWithService();
  const { admin, item, repair } = shop;
  const setKind = (record, itemType) => admin.put(`/items/${record._id}`, { itemType });

  const mistake = await addItem(shop, { name: 'Stitching', sellingPrice: 80, reorderLevel: 3 });
  const service = ok(await setKind(mistake, 'service'));
  assert.deepEqual([service.itemType, service.reorderLevel], ['service', undefined]);
  assert.equal(ok(await setKind(mistake, 'finished_good')).itemType, 'finished_good');

  refused(await setKind(item, 'service'), /^Towel was already used, so it cannot become a service/);
  assert.equal(ok(await setKind(item, 'raw_material')).itemType, 'raw_material');

  const sale = ok(await shop.sell({ items: [line(repair)] }));
  ok(await admin.post(`/sales/${sale._id}/void`));
  refused(await setKind(repair, 'finished_good'), /^Repair was already used, so it cannot stop being a service/);
  // Other details can still change, and the kind stays when it is not sent.
  assert.equal(ok(await admin.put(`/items/${repair._id}`, { itemType: 'service', sellingPrice: 320 })).sellingPrice, 320);
  assert.equal(ok(await admin.put(`/items/${repair._id}`, { name: 'Repairs' })).itemType, 'service');

  const waiting = await addItem(shop, { name: 'Sheet', sellingPrice: 90 });
  ok(await shop.staff.post('/stock/requests', { warehouseId: shop.warehouse._id, itemId: waiting._id, type: 'IN', quantity: 1 }));
  refused(await setKind(waiting, 'service'), /^Sheet was already used/);
});

test('the report splits goods and services, also after a service was deleted', async () => {
  const shop = await shopWithService();
  const { admin, item, repair } = shop;
  const report = async () => ok(await admin.get('/sales/profit/summary'));
  assert.deepEqual([(await report()).servicesTotal, (await report()).discountTotal], [0, 0]);

  ok(await shop.sell({ items: [line(item, 5), line(repair, 2)], discount: 100 }));
  ok(await shop.sell({ items: [line(repair)] }));
  ok(await shop.sell());
  const cancelled = ok(await shop.sell({ items: [line(repair, 7)] }));
  ok(await admin.post(`/sales/${cancelled._id}/void`));
  ok(await admin.post(`/deleted/item/${repair._id}`));

  const { servicesTotal, discountTotal, sellingTotal, manufacturingTotal, profit, totalSales } = await report();
  assert.deepEqual({ servicesTotal, discountTotal, sellingTotal, manufacturingTotal, profit, totalSales }, {
    servicesTotal: 900,
    discountTotal: 100,
    sellingTotal: 1800,
    manufacturingTotal: 900,
    profit: 900,
    totalSales: 3,
  });
});

test('staff sell services without seeing what they cost', async () => {
  const shop = await shopWithService();
  const sale = await shop.sell({ items: [line(shop.repair)] }, shop.staff);
  ok(sale);
  for (const response of [sale, await shop.staff.get('/items'), await shop.staff.get(`/sales/${sale.body._id}`)]) {
    assert.doesNotMatch(JSON.stringify(response.body), /manufacturing|profit/i);
  }
  assert.equal((await shop.staff.post('/items', { name: 'Delivery', itemType: 'service', sellingPrice: 5 })).status, 403);
});
