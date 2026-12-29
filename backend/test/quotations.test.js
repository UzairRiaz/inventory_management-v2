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

/** A shop with 50 towels at Rs 100, a repair at Rs 300, and helpers for quotations. */
async function quotingShop() {
  const shop = await createShop(api);
  const repair = ok(await shop.admin.post('/items', { name: 'Repair', itemType: 'service', sellingPrice: 300 }));
  const line = (item, quantity = 1, more = {}) => ({ itemId: item._id, quantity, ...more });
  return {
    ...shop,
    repair,
    line,
    quote: (body = {}, user = shop.admin) =>
      user.post('/quotations', { customerId: shop.customer._id, items: [line(shop.item, 5, { unitSellingPrice: 90 })], ...body }),
    find: async (quotation) => ok(await shop.admin.get(`/quotations/${quotation._id}`)),
    list: async (filter) => ok(await shop.admin.get(`/quotations?filter=${filter}`)).map((row) => row.customerName),
  };
}

const everything = async (shop) => ({
  stock: await shop.stockOf(),
  ledger: await shop.ledger(),
  sales: ok(await shop.admin.get('/sales')),
  profit: ok(await shop.admin.get('/sales/profit/summary')),
  balances: ok(await shop.admin.get('/customers/balances')),
  dashboard: ok(await shop.admin.get('/dashboard')),
  movements: await mongoose.models.StockMovement.countDocuments({ organization: shop.organization._id }),
});

test('a quotation is saved with its prices and changes nothing else', async () => {
  const shop = await quotingShop();
  const { item, repair, line } = shop;
  const before = await everything(shop);

  // 500 towels is more than there is: a quotation can offer what is not in stock yet.
  const { _id } = ok(await shop.quote({ items: [line(item, 500, { unitSellingPrice: 90 }), line(repair)], discount: 300, validUntil: '2030-01-31' }));
  const saved = await shop.find({ _id });
  assert.deepEqual([saved.sellingTotal, saved.discount, saved.customerName, saved.quotedBy], [45000, 300, 'Hassan', 'Admin']);
  assert.deepEqual(saved.items.map((row) => [row.item.name, row.unitSellingPrice, row.lineSellingTotal]), [['Towel', 90, 45000], ['Repair', 300, 300]]);
  assert.equal(saved.validUntil, '2030-01-31T18:59:59.999Z');

  ok(await shop.admin.put(`/quotations/${_id}`, { discount: 0 }));
  ok(await shop.admin.post(`/quotations/${_id}/void`));
  assert.deepEqual(await everything(shop), before);
});

test('a quotation needs a customer and items, and a double tap saves one', async () => {
  const shop = await quotingShop();
  refused(await shop.quote({ customerId: undefined }), /^Select a customer or enter a customer name$/);
  refused(await shop.quote({ customerId: undefined, customerName: '  ' }), /^Select a customer or enter a customer name$/);
  refused(await shop.quote({ items: [] }), /^Add at least one item$/);
  refused(await shop.quote({ discount: 451 }), /discount cannot be more/);
  refused(await shop.quote({ validUntil: 'soon' }), /^Invalid date$/);

  const taps = await Promise.all([1, 2].map(() => shop.quote({ customerId: undefined, customerName: 'Mrs. Tariq', clientRequestId: 'tap' })));
  assert.equal(ok(taps[0])._id, ok(taps[1])._id);
  assert.deepEqual(await shop.list('open'), ['Mrs. Tariq']);
  assert.deepEqual(ok(await shop.admin.get('/quotations?q=tariq&limit=10')).items.length, 1);
});

test('editing keeps what was not sent, and can clear the last day', async () => {
  const shop = await quotingShop();
  const { admin, item, line } = shop;
  const { _id } = ok(await shop.quote({ validUntil: '2030-01-31', discount: 50 }));

  const edited = ok(await admin.put(`/quotations/${_id}`, { items: [line(item, 10)] }));
  // The price that was quoted stays, even though the item costs more.
  assert.deepEqual([edited.items[0].unitSellingPrice, edited.sellingTotal, edited.discount], [90, 850, 50]);
  assert.equal(edited.validUntil, '2030-01-31T18:59:59.999Z');

  const cleared = ok(await admin.put(`/quotations/${_id}`, { validUntil: '', customerName: 'Bilal' }));
  assert.deepEqual([cleared.validUntil, cleared.customer, cleared.customerName, cleared.sellingTotal], [undefined, undefined, 'Bilal', 850]);
});

test('a sale made from a quotation closes it, and cancelling the sale opens it again', async () => {
  const shop = await quotingShop();
  const { admin, item, repair, line } = shop;
  const quotation = ok(await shop.quote({ items: [line(item, 5, { unitSellingPrice: 90 }), line(repair)] }));
  // The cost of the day of the sale counts, not of the day of the quotation.
  ok(await admin.put(`/items/${item._id}`, { manufacturingPrice: 70, sellingPrice: 120 }));

  const items = [line(item, 5, { unitSellingPrice: 90 }), line(repair)];
  const sale = ok(await shop.sell({ items, quotationId: quotation._id }));
  assert.deepEqual([sale.quotation, sale.sellingTotal, sale.profit], [quotation._id, 750, 400]);
  assert.equal(await shop.stockOf(), 45);
  assert.equal((await shop.find(quotation)).sale, sale._id);
  assert.deepEqual([await shop.list('open'), await shop.list('sold')], [[], ['Hassan']]);

  refused(await shop.sell({ items, quotationId: quotation._id }), /^This quotation was already sold$/);
  refused(await admin.put(`/quotations/${quotation._id}`, { discount: 1 }), /^This quotation was already sold$/);
  refused(await admin.post(`/quotations/${quotation._id}/void`), /^This quotation was already sold$/);
  assert.equal(await shop.stockOf(), 45);

  ok(await admin.post(`/sales/${sale._id}/void`));
  assert.deepEqual([await shop.list('open'), await shop.list('sold')], [['Hassan'], []]);
  const again = ok(await shop.sell({ items, quotationId: quotation._id }));
  assert.equal((await shop.find(quotation)).sale, again._id);
});

test('a sale that fails leaves the quotation open', async () => {
  const shop = await quotingShop();
  const items = [shop.line(shop.item, 51)];
  const quotation = ok(await shop.quote({ items }));
  refused(await shop.sell({ items, quotationId: quotation._id }), /Not enough stock/);
  assert.equal((await shop.find(quotation)).sale, undefined);
  assert.deepEqual(await shop.list('open'), ['Hassan']);
});

test('two people cannot sell the same quotation', async () => {
  const shop = await quotingShop();
  const quotation = ok(await shop.quote());
  const results = await Promise.all([shop.admin, shop.staff, shop.manager].map((user) => shop.sell({ quotationId: quotation._id }, user)));
  assert.deepEqual(results.map((row) => row.status).sort(), [201, 400, 400]);
  assert.equal(await shop.stockOf(), 45);
});

test('a cancelled quotation is kept, and cannot be sold or changed', async () => {
  const shop = await quotingShop();
  const { admin } = shop;
  const quotation = ok(await shop.quote());
  ok(await admin.post(`/quotations/${quotation._id}/void`, { reason: 'Too expensive' }));
  const saved = await shop.find(quotation);
  assert.deepEqual([saved.status, saved.voidedBy, saved.voidReason], ['void', 'Admin', 'Too expensive']);
  assert.deepEqual([await shop.list('open'), await shop.list('void')], [[], ['Hassan']]);
  refused(await shop.sell({ quotationId: quotation._id }), /^This quotation has been cancelled$/);
  refused(await admin.put(`/quotations/${quotation._id}`, { discount: 1 }), /^This quotation has been cancelled$/);
});

test('deleted items and customers cannot be quoted, and old quotations keep their names', async () => {
  const shop = await quotingShop();
  const { admin, repair, line } = shop;
  const quotation = ok(await shop.quote({ items: [line(repair)] }));
  ok(await admin.post(`/deleted/item/${repair._id}`));

  refused(await shop.quote({ items: [line(repair)] }), /^Repair was deleted/);
  assert.equal((await shop.find(quotation)).items[0].item.name, 'Repair');
  assert.equal(ok(await admin.put(`/quotations/${quotation._id}`, { discount: 10 })).sellingTotal, 290);
  refused(await shop.sell({ items: [line(repair)], quotationId: quotation._id }), /^Repair was deleted/);

  const bilal = ok(await admin.post('/customers', { name: 'Bilal' }));
  ok(await admin.post(`/deleted/customer/${bilal._id}`));
  refused(await shop.quote({ customerId: bilal._id }), /^Bilal was deleted/);
});

test('staff make, edit, sell and cancel quotations without seeing costs', async () => {
  const shop = await quotingShop();
  const { staff } = shop;
  const created = await shop.quote({}, staff);
  const { _id } = ok(created);
  // Also one that somebody else made.
  const other = ok(await shop.quote());
  const edited = await staff.put(`/quotations/${other._id}`, { discount: 5 });
  assert.equal(ok(edited).sellingTotal, 445);
  const cancelled = await staff.post(`/quotations/${other._id}/void`, { reason: 'Too expensive' });
  assert.equal(ok(cancelled).quotation.voidedBy, 'Staff');

  const responses = [created, edited, cancelled, await staff.get('/quotations'), await staff.get(`/quotations/${_id}`), await shop.admin.get(`/quotations/${_id}`)];
  for (const response of responses) assert.doesNotMatch(JSON.stringify(ok(response)), /manufacturing|profit/i);
  ok(await shop.sell({ quotationId: _id }, staff));

  // Cancelling the sale itself is still not for staff.
  const { sale } = await shop.find({ _id });
  assert.equal((await staff.post(`/sales/${sale}/void`)).status, 403);
});

test('another shop cannot see, change or sell a quotation', async () => {
  const [shop, other] = [await quotingShop(), await quotingShop()];
  const { _id } = ok(await shop.quote());
  assert.deepEqual(await other.list('open'), []);
  assert.equal((await other.admin.get(`/quotations/${_id}`)).status, 404);
  assert.equal((await other.admin.put(`/quotations/${_id}`, { discount: 5 })).status, 404);
  assert.equal((await other.admin.post(`/quotations/${_id}/void`)).status, 404);
  assert.equal((await other.sell({ quotationId: _id })).status, 404);
  assert.equal((await other.quote({ customerId: shop.customer._id })).status, 404);
  assert.equal((await shop.find({ _id })).sale, undefined);
});
