import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShop, useApi } from './helpers.js';

const api = useApi();

test('a cash sale moves stock and is fully paid in the ledger', async () => {
  const shop = await createShop(api);
  const { status, body: sale } = await shop.sell();

  assert.equal(status, 201);
  assert.equal(sale.sellingTotal, 500);
  assert.equal(sale.profit, 200);
  assert.equal(sale.remainingAmount, 0);
  assert.equal(await shop.stockOf(), 45);
  assert.deepEqual((await shop.ledger()).map((entry) => entry.amount), [500]);
});

test('a sale without enough stock changes nothing', async () => {
  const shop = await createShop(api, { stock: 10 });
  const other = (await shop.admin.post('/items', { name: 'Sheet', manufacturingPrice: 1, sellingPrice: 2 })).body;

  const { status, body } = await shop.sell({
    items: [{ itemId: shop.item._id, quantity: 4 }, { itemId: other._id, quantity: 1 }],
  });

  assert.equal(status, 400);
  assert.match(body.message, /Not enough stock for Sheet/);
  assert.equal(await shop.stockOf(), 10);
  assert.equal((await shop.admin.get('/sales')).body.length, 0);
  assert.equal((await shop.ledger()).length, 0);
});

test('pressing Save twice records one sale', async () => {
  const shop = await createShop(api);
  const [first, second] = await Promise.all([
    shop.sell({ clientRequestId: 'tap' }),
    shop.sell({ clientRequestId: 'tap' }),
  ]);
  const third = await shop.sell({ clientRequestId: 'tap' });

  assert.equal(first.body._id, second.body._id);
  assert.equal(first.body._id, third.body._id);
  assert.equal(await shop.stockOf(), 45);
});

test('two people cannot sell the same last units', async () => {
  const shop = await createShop(api, { stock: 5 });
  const results = await Promise.all([shop.sell(), shop.sell({}, shop.staff)]);

  assert.deepEqual(results.map((r) => r.status).sort(), [201, 400]);
  assert.equal(await shop.stockOf(), 0);
});

test('editing an old sale keeps the cost it was sold at', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();
  await shop.admin.put(`/items/${shop.item._id}`, { manufacturingPrice: 90, sellingPrice: 150 });

  const { status, body } = await shop.admin.put(`/sales/${sale._id}`, {
    items: [{ itemId: shop.item._id, quantity: 6, unitSellingPrice: 100 }],
  });

  assert.equal(status, 200);
  assert.equal(body.items[0].unitManufacturingPrice, 60);
  assert.equal(body.profit, 240);
  assert.equal(await shop.stockOf(), 44);
});

test('a rejected edit leaves stock, sale and ledger untouched', async () => {
  const shop = await createShop(api, { stock: 10 });
  const { body: sale } = await shop.sell();
  const { status } = await shop.admin.put(`/sales/${sale._id}`, { items: [{ itemId: shop.item._id, quantity: 11 }] });

  assert.equal(status, 400);
  assert.equal(await shop.stockOf(), 5);
  assert.equal((await shop.admin.get('/sales')).body[0].sellingTotal, 500);
});

test('an edit can use the units already on the sale', async () => {
  const shop = await createShop(api, { stock: 5 });
  const { body: sale } = await shop.sell();
  const { status } = await shop.admin.put(`/sales/${sale._id}`, { items: [{ itemId: shop.item._id, quantity: 4 }] });
  assert.equal(status, 200);
  assert.equal(await shop.stockOf(), 1);
});

test('editing a cash sale updates its payment and ledger entry', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();
  const { body } = await shop.admin.put(`/sales/${sale._id}`, { items: [{ itemId: shop.item._id, quantity: 7 }] });

  assert.equal(body.amountPaid, 700);
  assert.equal(body.payments[0].amount, 700);
  assert.deepEqual((await shop.ledger()).map((entry) => entry.amount), [700]);
});

test('changing a sale between cash and credit moves the debt', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();

  const credit = await shop.admin.put(`/sales/${sale._id}`, { paymentType: 'credit' });
  assert.equal(credit.body.remainingAmount, 500);
  assert.equal((await shop.ledger()).length, 0);

  const cash = await shop.admin.put(`/sales/${sale._id}`, { paymentType: 'cash' });
  assert.equal(cash.body.remainingAmount, 0);
  assert.deepEqual((await shop.ledger()).map((entry) => entry.amount), [500]);
});

test('a sale total cannot drop below what was already paid', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell({ paymentType: 'credit', amountPaid: 400 });
  const { status } = await shop.admin.put(`/sales/${sale._id}`, { items: [{ itemId: shop.item._id, quantity: 1 }] });
  assert.equal(status, 400);
});

test('credit payments are checked, and a repeated tap counts once', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell({ paymentType: 'credit' });
  const pay = (body) => shop.staff.post(`/sales/${sale._id}/payments`, body);

  assert.equal((await pay({ amount: 501 })).status, 400);
  assert.equal((await pay({ amount: 'abc' })).status, 400);

  await Promise.all([pay({ amount: 200.1, clientRequestId: 'p1' }), pay({ amount: 200.1, clientRequestId: 'p1' })]);
  const { body } = await pay({ amount: 99.9 });
  assert.equal(body.amountPaid, 300);
  assert.equal(body.remainingAmount, 200);
  assert.equal((await shop.ledger()).length, 2);

  const removed = await shop.admin.delete(`/sales/${sale._id}/payments/${body.payments[0]._id}`);
  assert.equal(removed.body.sale.remainingAmount, 400.1);
  assert.equal((await shop.ledger()).length, 1);
});

test('a cash payment cannot be deleted into an invisible debt', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();
  const { status, body } = await shop.admin.delete(`/sales/${sale._id}/payments/${sale.payments[0]._id}`);
  assert.equal(status, 400);
  assert.match(body.message, /change it to Credit/);
});

test('deleting a sale returns stock and keeps a copy in the activity log', async () => {
  const shop = await createShop(api);
  const { body: sale } = await shop.sell();
  assert.equal((await shop.admin.delete(`/sales/${sale._id}`)).status, 200);

  assert.equal(await shop.stockOf(), 50);
  assert.equal((await shop.ledger()).length, 0);
  const log = (await shop.admin.get('/activity')).body.find((entry) => entry.actionType === 'SALE_DELETE');
  assert.equal(log.details.deletedSale.sellingTotal, 500);
  assert.equal(log.details.deletedSale._id, sale._id);
});

test('a renamed customer has one balance, with the opening balance counted once', async () => {
  const shop = await createShop(api);
  await shop.sell({ paymentType: 'credit' });
  await shop.admin.put(`/customers/${shop.customer._id}`, { name: 'Hassan & Sons' });
  await shop.sell({ paymentType: 'credit' });
  await shop.sell({ paymentType: 'credit', customerId: undefined, customerName: 'Walk-in Ali' });

  const { body } = await shop.admin.get('/sales/credits/outstanding-by-customer');
  assert.deepEqual(
    body.map((row) => [row.customerName, row.totalOutstanding, row.totalSales]),
    [['Hassan & Sons', 1500, 2], ['Walk-in Ali', 500, 1]]
  );
});

test('the profit report includes the whole "to" day', async () => {
  const shop = await createShop(api);
  await shop.sell({ soldAt: '2026-03-31T18:30:00.000Z' }); // 11:30 pm in Pakistan
  await shop.sell({ soldAt: '2026-03-31T19:30:00.000Z' }); // 12:30 am the next day
  const { body } = await shop.admin.get('/sales/profit/summary?from=2026-03-31&to=2026-03-31');
  assert.equal(body.totalSales, 1);
  assert.equal((await shop.admin.get('/sales?from=nonsense')).status, 400);
});
