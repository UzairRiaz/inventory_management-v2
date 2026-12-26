import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { createShop, useApi } from './helpers.js';

const api = useApi();

const remove = (shop, kind, record, user = shop.admin) => user.post(`/deleted/${kind}/${record._id}`);
const restore = (shop, kind, record, user = shop.admin) => user.post(`/deleted/${kind}/${record._id}/restore`);
const deletedNames = async (shop) => (await shop.admin.get('/deleted')).body.map((row) => row.name);
const namesIn = async (shop, path) => (await shop.admin.get(path)).body.map((row) => row.name);

const ok = ({ status, body }) => {
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const refused = ({ status, body }, message) => {
  assert.equal(status, 400, JSON.stringify(body));
  assert.match(body.message, message);
};

const add = async (shop, path, body) => ok(await shop.admin.post(path, body));
const buy = (shop, body = {}) =>
  shop.admin.post('/purchases', { warehouseId: shop.warehouse._id, itemId: shop.item._id, quantity: 10, unitPrice: 70, ...body });

/** Hassan with nothing due, and all 50 towels sold to them for cash. */
async function soldOutShop() {
  const shop = await createShop(api);
  ok(await shop.admin.put(`/customers/${shop.customer._id}`, { openingBalance: 0 }));
  const sale = ok(await shop.sell({ items: [{ itemId: shop.item._id, quantity: 50 }] }));
  return { ...shop, sale };
}

const countRecords = async (organization) => {
  const id = new mongoose.Types.ObjectId(organization._id);
  const counts = {};
  for (const model of Object.values(mongoose.models)) {
    if (model.schema.path('organization')) counts[model.modelName] = await model.countDocuments({ organization: id });
  }
  return counts;
};

test('each kind leaves its lists, shows in Deleted and comes back unchanged', async () => {
  const shop = await createShop(api);
  const records = {
    item: ['/items', { name: 'Old napkin', sku: 'N-1', manufacturingPrice: 5, sellingPrice: 9, reorderLevel: 3 }, 'N-1'],
    customer: ['/customers', { name: 'Old customer', phone: '0300 1' }, '0300 1'],
    supplier: ['/vendors', { name: 'Old mill', phone: '0300 2' }, '0300 2'],
    warehouse: ['/warehouses', { name: 'Old godown', location: 'Lahore' }, 'Lahore'],
  };
  const alsoIn = { customer: '/customers/balances', supplier: '/purchases/suppliers' };

  for (const [kind, [path, body, detail]] of Object.entries(records)) {
    const { _id, name } = await add(shop, path, body);
    const find = async () => (await shop.admin.get(path)).body.find((row) => row._id === _id);
    const before = await find();

    ok(await remove(shop, kind, { _id }));
    assert.equal(await find(), undefined, kind);
    if (alsoIn[kind]) assert.ok(!(await namesIn(shop, alsoIn[kind])).includes(name));

    const row = (await shop.admin.get('/deleted')).body.find((entry) => entry._id === _id);
    assert.deepEqual([row.kind, row.name, row.detail, row.deletedBy], [kind, name, detail, 'Admin']);
    assert.ok(Date.now() - new Date(row.deletedAt) < 60000);

    ok(await restore(shop, kind, { _id }));
    assert.deepEqual(await find(), before, kind);
    if (alsoIn[kind]) assert.ok((await namesIn(shop, alsoIn[kind])).includes(name));
    assert.deepEqual(await deletedNames(shop), []);
  }

  const low = async () => (await shop.admin.get('/dashboard')).body.lowStock.map((row) => row.name);
  const napkin = (await shop.admin.get('/items')).body.find((row) => row.name === 'Old napkin');
  assert.deepEqual(await low(), ['Old napkin']);
  ok(await remove(shop, 'item', napkin));
  assert.deepEqual(await low(), []);
});

test('the newest deletion is first, doing it twice is harmless, and both are in the activity log', async () => {
  const shop = await createShop(api);
  const first = await add(shop, '/items', { name: 'First', sellingPrice: 1 });
  const second = await add(shop, '/customers', { name: 'Second' });
  ok(await remove(shop, 'item', first, shop.manager));
  ok(await remove(shop, 'customer', second));
  const again = ok(await remove(shop, 'item', first));
  assert.equal(again.deletedBy, 'Manager');
  assert.deepEqual(await deletedNames(shop), ['Second', 'First']);

  ok(await restore(shop, 'item', first, shop.manager));
  ok(await restore(shop, 'item', first));
  const logs = (await shop.admin.get('/activity?limit=100')).body.items;
  const of = (type) => logs.filter((log) => log.actionType === type).map((log) => log.details.name);
  assert.deepEqual([of('ITEM_DELETE'), of('ITEM_RESTORE'), of('CUSTOMER_DELETE')], [['First'], ['First'], ['Second']]);
});

test('nothing with stock, money or a waiting request can be deleted', async () => {
  const shop = await createShop(api);
  refused(await remove(shop, 'item', shop.item), /Towel still has 50 in stock/);
  refused(await remove(shop, 'warehouse', shop.warehouse), /at least one warehouse/);
  refused(await remove(shop, 'customer', shop.customer), /Hassan still owes Rs 500\./);

  const godown = await add(shop, '/warehouses', { name: 'Godown' });
  refused(await remove(shop, 'warehouse', shop.warehouse), /Shop still has stock of 1 item\./);

  const napkin = await add(shop, '/items', { name: 'Napkin', sellingPrice: 10 });
  const request = ok(await shop.staff.post('/stock/requests', { warehouseId: godown._id, itemId: napkin._id, type: 'IN', quantity: 5 }));
  refused(await remove(shop, 'item', napkin), /waiting for an answer/);
  refused(await remove(shop, 'warehouse', godown), /waiting for an answer/);
  ok(await shop.admin.post(`/stock/requests/${request._id}/reject`));
  ok(await remove(shop, 'item', napkin));
  ok(await remove(shop, 'warehouse', godown));

  ok(await shop.admin.post('/receipts', { customerId: shop.customer._id, amount: 800 }));
  refused(await remove(shop, 'customer', shop.customer), /still has an advance of Rs 300\./);

  const mill = await add(shop, '/vendors', { name: 'Mill' });
  ok(await buy(shop, { vendorId: mill._id, paymentType: 'credit' }));
  // Typed by name, so it counts for the saved supplier too.
  ok(await buy(shop, { supplier: 'mill', quantity: 1, paymentType: 'credit' }));
  refused(await remove(shop, 'supplier', mill), /You still owe Mill Rs 770\./);
  assert.deepEqual(await deletedNames(shop), ['Godown', 'Napkin']);
});

test('staff and other shops cannot delete, see or bring back anything', async () => {
  const shop = await createShop(api);
  const other = await createShop(api);
  const napkin = await add(shop, '/items', { name: 'Napkin', sellingPrice: 10 });

  assert.equal((await remove(shop, 'item', napkin, shop.staff)).status, 403);
  assert.equal((await shop.staff.get('/deleted')).status, 403);
  assert.equal((await remove(shop, 'item', napkin, other.admin)).status, 404);
  ok(await remove(shop, 'item', napkin));
  assert.equal((await restore(shop, 'item', napkin, shop.staff)).status, 403);
  assert.equal((await restore(shop, 'item', napkin, other.admin)).status, 404);
  assert.deepEqual((await other.admin.get('/deleted')).body, []);
  assert.equal((await shop.admin.post(`/deleted/user/${napkin._id}`)).status, 404);
  assert.equal((await shop.admin.post(`/deleted/constructor/${napkin._id}`)).status, 404);
});

test('a deleted record cannot be used for anything new or edited', async () => {
  const shop = await createShop(api);
  const napkin = await add(shop, '/items', { name: 'Napkin', sellingPrice: 10 });
  const godown = await add(shop, '/warehouses', { name: 'Godown' });
  const bilal = await add(shop, '/customers', { name: 'Bilal' });
  const mill = await add(shop, '/vendors', { name: 'Mill' });
  const sale = ok(await shop.sell());
  const purchase = ok(await buy(shop));
  await Promise.all([remove(shop, 'item', napkin), remove(shop, 'warehouse', godown), remove(shop, 'customer', bilal), remove(shop, 'supplier', mill)]);
  assert.equal((await deletedNames(shop)).length, 4);

  const { admin, item } = shop;
  const line = [{ itemId: napkin._id, quantity: 1 }];
  const attempts = [
    shop.sell({ items: line }),
    shop.sell({ warehouseId: godown._id }),
    shop.sell({ customerId: bilal._id }),
    admin.put(`/sales/${sale._id}`, { items: line }),
    admin.put(`/sales/${sale._id}`, { customerId: bilal._id }),
    buy(shop, { itemId: napkin._id }),
    buy(shop, { warehouseId: godown._id }),
    buy(shop, { vendorId: mill._id }),
    admin.put(`/purchases/${purchase._id}`, { vendorId: mill._id }),
    admin.post('/receipts', { customerId: bilal._id, amount: 5 }),
    admin.post('/receipts/preview', { customerId: bilal._id }),
    admin.post(`/customers/${bilal._id}/payments`, { amount: 5 }),
    admin.post('/stock/adjust', { warehouseId: godown._id, itemId: item._id, type: 'IN', quantity: 1 }),
    shop.staff.post('/stock/requests', { warehouseId: shop.warehouse._id, itemId: napkin._id, type: 'IN', quantity: 1 }),
    admin.post('/ledger', { type: 'credit', itemId: napkin._id, quantity: 1 }),
    admin.put(`/items/${napkin._id}`, { name: 'X' }),
    admin.put(`/customers/${bilal._id}`, { name: 'X' }),
    admin.put(`/vendors/${mill._id}`, { name: 'X' }),
  ];
  for (const attempt of attempts) refused(await attempt, /^(Napkin|Godown|Bilal|Mill) was deleted\. Bring it back first\.$/);
  assert.equal((await deletedNames(shop)).length, 4);
});

test('old sales and statements keep the names, and an old sale can still be edited', async () => {
  const shop = await soldOutShop();
  ok(await remove(shop, 'item', shop.item));
  ok(await remove(shop, 'customer', shop.customer));

  const sale = ok(await shop.admin.get(`/sales/${shop.sale._id}`));
  assert.deepEqual([sale.customer.name, sale.items[0].item.name], ['Hassan', 'Towel']);
  const account = ok(await shop.admin.get(`/customers/${shop.customer._id}/account`));
  assert.equal(account.customer.name, 'Hassan');
  assert.equal(account.customer.deletedBy, 'Admin');
  assert.equal(account.statement.lines.filter((line) => line.kind === 'sale').length, 1);
  assert.equal(ok(await shop.admin.get('/stock/movements')).items[0].item.name, 'Towel');

  const line = { itemId: shop.item._id, quantity: 50, unitSellingPrice: 90 };
  const edited = ok(await shop.admin.put(`/sales/${sale._id}`, { customerId: shop.customer._id, items: [line] }));
  assert.equal(edited.sellingTotal, 4500);
  assert.deepEqual((await deletedNames(shop)).sort(), ['Hassan', 'Towel']);
});

test('cancelling an old sale brings back its item and warehouse with the stock', async () => {
  const shop = await soldOutShop();
  await add(shop, '/warehouses', { name: 'Godown' });
  ok(await remove(shop, 'item', shop.item));
  ok(await remove(shop, 'warehouse', shop.warehouse));
  ok(await remove(shop, 'customer', shop.customer));
  assert.deepEqual((await shop.admin.get('/stock')).body, []);

  ok(await shop.admin.post(`/sales/${shop.sale._id}/void`));
  assert.equal(await shop.stockOf(), 50);
  assert.ok((await namesIn(shop, '/items')).includes('Towel'));
  assert.ok((await namesIn(shop, '/warehouses')).includes('Shop'));
  // The sale was paid in cash, so the customer has no balance and stays deleted.
  assert.deepEqual(await deletedNames(shop), ['Hassan']);
});

test('a customer with a balance again comes back', async () => {
  const balance = async (shop) => (await shop.admin.get('/customers/balances')).body.find((row) => row.name === 'Hassan')?.total;

  // Cancelling a payment brings the debt back.
  const shop = await createShop(api);
  ok(await shop.sell({ paymentType: 'credit' }));
  const receipt = ok(await shop.admin.post('/receipts', { customerId: shop.customer._id, amount: 1000 }));
  ok(await remove(shop, 'customer', shop.customer));
  assert.equal(await balance(shop), undefined);
  ok(await shop.admin.post(`/receipts/${receipt._id}/void`));
  assert.equal(await balance(shop), 1000);

  // So does cancelling the payment of an old balance.
  const old = await createShop(api);
  const payment = ok(await old.admin.post(`/customers/${old.customer._id}/payments`, { amount: 500 }));
  ok(await remove(old, 'customer', old.customer));
  ok(await old.admin.post(`/customers/${old.customer._id}/payments/${payment._id}/void`));
  assert.equal(await balance(old), 500);

  // Changing a paid sale to credit.
  const edited = await soldOutShop();
  ok(await remove(edited, 'customer', edited.customer));
  ok(await edited.admin.put(`/sales/${edited.sale._id}`, { paymentType: 'credit' }));
  const sale = ok(await edited.admin.get(`/sales/${edited.sale._id}`));
  if (sale.remainingAmount === 0) ok(await edited.admin.post(`/sales/${sale._id}/payments/${sale.payments[0]._id}/void`));
  assert.equal(await balance(edited), 5000);

  // Cancelling a sale that used an advance gives the advance back.
  const advance = await createShop(api);
  ok(await advance.admin.post('/receipts', { customerId: advance.customer._id, amount: 1000 }));
  const used = ok(await advance.sell({ paymentType: 'credit' }));
  ok(await remove(advance, 'customer', advance.customer));
  ok(await advance.admin.post(`/sales/${used._id}/void`));
  assert.equal(await balance(advance), -500);

  for (const each of [shop, old, edited, advance]) assert.deepEqual(await deletedNames(each), []);
});

test('a supplier we owe again comes back, also when the purchase only has their name', async () => {
  for (const by of ['id', 'name']) {
    const shop = await createShop(api);
    const mill = await add(shop, '/vendors', { name: 'Mill' });
    const purchase = ok(await buy(shop, by === 'id' ? { vendorId: mill._id } : { supplier: 'Mill' }));
    ok(await remove(shop, 'supplier', mill));
    assert.deepEqual(await namesIn(shop, '/purchases/suppliers'), []);

    // Editing the note of an old purchase leaves its supplier deleted.
    if (by === 'id') ok(await shop.admin.put(`/purchases/${purchase._id}`, { vendorId: mill._id, note: 'Checked' }));
    assert.deepEqual(await deletedNames(shop), ['Mill']);

    ok(await shop.admin.post(`/purchases/${purchase._id}/payments/${purchase.payments[0]._id}/void`));
    const [supplier] = (await shop.admin.get('/purchases/suppliers')).body;
    assert.deepEqual([supplier.name, supplier.owed, supplier.vendorId], ['Mill', 700, mill._id]);
    assert.deepEqual(await deletedNames(shop), []);
  }

  // A new unpaid purchase typed with the name of a deleted supplier.
  const shop = await createShop(api);
  const mill = await add(shop, '/vendors', { name: 'Mill' });
  ok(await remove(shop, 'supplier', mill));
  ok(await buy(shop, { supplier: 'Mill', paymentType: 'credit' }));
  assert.deepEqual(await deletedNames(shop), []);
});

test('the same name again: the message points to Deleted, and a raw material comes back by itself', async () => {
  const shop = await createShop(api, { stock: 0 });
  const godown = await add(shop, '/warehouses', { name: 'Godown' });
  ok(await remove(shop, 'item', shop.item));
  ok(await remove(shop, 'warehouse', godown));

  const sameItem = await shop.admin.post('/items', { name: ' Towel ', sellingPrice: 5 });
  assert.equal(sameItem.status, 409);
  assert.equal(sameItem.body.message, 'You deleted an item with this name. Bring it back from Deleted.');
  const napkin = await add(shop, '/items', { name: 'Napkin', sellingPrice: 5 });
  assert.match((await shop.admin.put(`/items/${napkin._id}`, { name: 'Towel' })).body.message, /You deleted an item/);
  assert.equal((await shop.admin.post('/warehouses', { name: 'Godown' })).body.message, 'You deleted a warehouse with this name. Bring it back from Deleted.');
  assert.match((await shop.admin.post('/items', { name: 'Napkin', sellingPrice: 5 })).body.message, /already exists/);

  const mill = await add(shop, '/vendors', { name: 'Mill' });
  const raw = { purchaseCategory: 'raw_material', itemId: undefined, vendorId: mill._id };
  refused(await buy(shop, { ...raw, rawMaterialName: 'Towel' }), /Towel was deleted/);
  const yarn = await add(shop, '/items', { name: 'Yarn', itemType: 'raw_material' });
  ok(await remove(shop, 'item', yarn));
  ok(await buy(shop, { ...raw, rawMaterialName: 'Yarn' }));
  assert.equal(await shop.stockOf(yarn), 10);
  assert.ok((await namesIn(shop, '/items')).includes('Yarn'));

  // A new supplier may have the name of a deleted one. Later purchases by name are theirs.
  ok(await remove(shop, 'supplier', mill));
  const newMill = await add(shop, '/vendors', { name: 'Mill' });
  ok(await buy(shop, { ...raw, vendorId: newMill._id, rawMaterialName: 'Yarn', paymentType: 'credit' }));
  const suppliers = (await shop.admin.get('/purchases/suppliers')).body;
  assert.deepEqual(suppliers.map((row) => [row.vendorId, row.owed]), [[newMill._id, 700]]);
  assert.ok((await deletedNames(shop)).includes('Mill'));
});

test('deleting removes no record and changes no total', async () => {
  const shop = await soldOutShop();
  const mill = await add(shop, '/vendors', { name: 'Mill' });
  const godown = await add(shop, '/warehouses', { name: 'Godown' });
  const totals = async () => {
    const { toReceive, toPay, today } = (await shop.admin.get('/dashboard')).body;
    return { toReceive, toPay, today, ledger: (await shop.ledger()).length };
  };
  const before = [await countRecords(shop.organization), await totals()];

  const all = { item: shop.item, customer: shop.customer, supplier: mill, warehouse: godown };
  for (const [kind, record] of Object.entries(all)) ok(await remove(shop, kind, record));
  const { ActivityLog, ...after } = await countRecords(shop.organization);
  assert.deepEqual({ ...after, ActivityLog: ActivityLog - 4 }, { ...before[0] });
  assert.deepEqual(await totals(), before[1]);
});
