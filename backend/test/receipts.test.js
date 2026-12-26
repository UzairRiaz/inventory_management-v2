import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShop, useApi } from './helpers.js';

const api = useApi();

/** Hassan owes 500 from before, then 500 for an older sale and 300 for a newer one. */
async function shopWithDues() {
  const shop = await createShop(api);
  const sell = async (quantity, soldAt) =>
    (await shop.sell({ paymentType: 'credit', soldAt, items: [{ itemId: shop.item._id, quantity }] })).body;
  const newer = await sell(3, '2026-06-20T08:00:00Z');
  const older = await sell(5, '2026-06-10T08:00:00Z');
  const customerId = shop.customer._id;
  return {
    ...shop,
    older,
    newer,
    preview: (amount) => shop.staff.post('/receipts/preview', { customerId, amount }),
    pay: (body, user = shop.staff) => user.post('/receipts', { customerId, ...body }),
    due: async () => {
      const [row] = (await shop.admin.get('/customers/balances')).body;
      return { opening: row.openingBalance, sales: row.creditSales, total: row.total };
    },
    sale: async (sale) => (await shop.admin.get(`/sales/${sale._id}`)).body,
  };
}

test('a payment clears the opening balance, then the oldest sale', async () => {
  const shop = await shopWithDues();
  const { body: preview } = await shop.preview(700);
  assert.equal(preview.total, 1300);
  assert.equal(preview.balanceAfter, 600);
  assert.deepEqual(preview.split.map((row) => [row.kind, row.due, row.applied]), [
    ['opening', 500, 500],
    ['sale', 500, 200],
    ['sale', 300, 0],
  ]);
  assert.equal(preview.split[1].sale, shop.older._id);
  assert.deepEqual(await shop.due(), { opening: 500, sales: 800, total: 1300 });

  const { status, body: receipt } = await shop.pay({ amount: 700, note: 'Cash' });
  assert.equal(status, 201);
  assert.equal(receipt.balanceAfter, 600);
  assert.deepEqual(await shop.due(), { opening: 0, sales: 600, total: 600 });
  assert.equal((await shop.sale(shop.older)).remainingAmount, 300);
  assert.equal((await shop.sale(shop.newer)).remainingAmount, 300);
  assert.deepEqual((await shop.ledger()).map((entry) => [entry.amount, entry.type, entry.automatic]), [[700, 'credit', true]]);
});

test('the split can be changed, but must fit the amount and the balances', async () => {
  const shop = await shopWithDues();
  const newest = (amount) => [{ kind: 'sale', sale: shop.newer._id, amount }];

  assert.equal((await shop.pay({ amount: 300, allocations: newest(200) })).status, 400);
  assert.equal((await shop.pay({ amount: 301, allocations: newest(301) })).status, 400);
  assert.equal((await shop.pay({ amount: 100, allocations: [{ kind: 'sale', sale: shop.customer._id, amount: 100 }] })).status, 400);
  assert.equal((await shop.pay({ amount: 100, allocations: [{ kind: 'opening', amount: -100 }] })).status, 400);
  assert.deepEqual(await shop.due(), { opening: 500, sales: 800, total: 1300 });

  assert.equal((await shop.pay({ amount: 300, allocations: newest(300) })).status, 201);
  assert.equal((await shop.sale(shop.newer)).remainingAmount, 0);
  assert.equal((await shop.sale(shop.older)).remainingAmount, 500);
});

test('an amount that is not above zero is refused', async () => {
  const shop = await shopWithDues();
  for (const amount of [0, -5, 'abc']) {
    assert.equal((await shop.pay({ amount })).status, 400);
    assert.equal((await shop.preview(amount)).status, 400);
  }
  assert.deepEqual(await shop.due(), { opening: 500, sales: 800, total: 1300 });
});

test('a double tap records one payment, and two at once never pay a bill twice', async () => {
  const shop = await shopWithDues();
  const taps = await Promise.all([1, 2, 3].map(() => shop.pay({ amount: 100, clientRequestId: 'tap' })));
  assert.equal(new Set(taps.map((tap) => tap.body._id)).size, 1);
  assert.equal((await shop.due()).total, 1200);

  const both = await Promise.all([shop.pay({ amount: 700 }), shop.pay({ amount: 700 })]);
  assert.deepEqual(both.map((result) => result.status), [201, 201]);
  // 1,200 was owed and 1,400 came in: every bill is paid once and 200 is kept as an advance.
  assert.deepEqual(await shop.due(), { opening: 0, sales: 0, total: -200 });
  for (const row of [shop.older, shop.newer]) {
    const sale = await shop.sale(row);
    assert.deepEqual([sale.amountPaid, sale.remainingAmount], [sale.sellingTotal, 0]);
  }
  assert.equal((await shop.ledger()).reduce((sum, entry) => sum + entry.amount, 0), 1500);
});

test('voiding a payment puts every balance back and keeps the record', async () => {
  const shop = await shopWithDues();
  const { body: receipt } = await shop.pay({ amount: 700 });

  assert.equal((await shop.staff.post(`/receipts/${receipt._id}/void`)).status, 403);
  assert.equal((await shop.admin.post(`/receipts/${receipt._id}/void`, { reason: 'Bounced' })).status, 200);
  assert.equal((await shop.admin.post(`/receipts/${receipt._id}/void`)).status, 400);

  assert.deepEqual(await shop.due(), { opening: 500, sales: 800, total: 1300 });
  assert.equal((await shop.ledger()).length, 0);
  assert.equal((await shop.admin.get('/receipts')).body.items.length, 0);
  const sale = await shop.sale(shop.older);
  assert.deepEqual([sale.payments.length, sale.voidedPayments.length], [0, 1]);
});

test('parts of a payment cannot be changed on their own', async () => {
  const shop = await shopWithDues();
  await shop.pay({ amount: 700 });
  const sale = await shop.sale(shop.older);
  const [opening] = (await shop.admin.get('/customers/payments')).body;
  const { body: other } = await shop.admin.post('/customers', { name: 'Other' });

  assert.equal((await shop.admin.delete(`/sales/${sale._id}/payments/${sale.payments[0]._id}`)).status, 400);
  assert.equal((await shop.admin.delete(`/customers/${shop.customer._id}/payments/${opening._id}`)).status, 400);
  assert.equal((await shop.admin.post(`/sales/${sale._id}/void`)).status, 400);
  assert.equal((await shop.admin.put(`/sales/${sale._id}`, { customerId: other._id })).status, 400);
  assert.equal((await shop.due()).total, 600);
});

test('the payment list and the statement show one line per payment', async () => {
  const shop = await shopWithDues();
  await shop.sell({ soldAt: '2026-06-25T08:00:00Z' });
  await shop.pay({ amount: 700, paidAt: '2026-07-01T08:00:00Z' });

  const { items } = (await shop.staff.get('/receipts?limit=10')).body;
  assert.deepEqual(items.map((row) => [row.amount, row.parts.length]), [[700, 2], [500, 1]]);
  assert.equal((await shop.staff.get('/receipts?from=2026-07-01&to=2026-07-01')).body.items.length, 1);

  const { statement, summary } = (await shop.staff.get(`/customers/${shop.customer._id}/account`)).body;
  assert.equal(statement.startingBalance, 500);
  assert.deepEqual(statement.lines.map((line) => line.balance), [1000, 1300, 1800, 1300, 600]);
  assert.equal(statement.closingBalance, summary.totalOutstanding);
});

test('a customer from another organization cannot be used', async () => {
  const [mine, other] = [await createShop(api), await createShop(api)];
  const body = { customerId: other.customer._id, amount: 100 };
  assert.equal((await mine.admin.post('/receipts/preview', body)).status, 404);
  assert.equal((await mine.admin.post('/receipts', body)).status, 404);
  const { body: receipt } = await other.admin.post('/receipts', body);
  assert.equal((await mine.admin.post(`/receipts/${receipt._id}/void`)).status, 404);
});
