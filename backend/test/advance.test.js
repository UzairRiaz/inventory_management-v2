import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createShop, useApi } from './helpers.js';

const api = useApi();

/** Hassan owes 500 and pays 800, so 300 is his advance. */
async function shopWithAdvance() {
  const shop = await createShop(api);
  const customerId = shop.customer._id;
  const pay = (body, user = shop.staff) => user.post('/receipts', { customerId, ...body });
  const account = async () => (await shop.admin.get(`/customers/${customerId}/account`)).body;
  const balance = async () => {
    const { summary, statement } = await account();
    const [row] = (await shop.admin.get('/customers/balances')).body;
    // The list, the account and the statement must always agree.
    assert.equal(row.total, summary.balance);
    assert.equal(statement.closingBalance, summary.balance);
    assert.ok(!(summary.advance > 0 && summary.totalOutstanding > 0), 'an advance and dues at the same time');
    return summary.balance;
  };
  const cash = async () => (await shop.admin.get('/ledger/profit/summary')).body.creditTotal;
  const credit = async (quantity, body = {}) =>
    (await shop.sell({ paymentType: 'credit', items: [{ itemId: shop.item._id, quantity }], ...body })).body;
  const receipt = (await pay({ amount: 800 })).body;
  return { ...shop, pay, account, balance, cash, credit, receipt };
}

test('money above what is owed becomes an advance, and the next credit sale uses it', async () => {
  const shop = await shopWithAdvance();
  assert.equal(shop.receipt.balanceAfter, -300);
  assert.deepEqual(shop.receipt.allocations.map((part) => [part.kind, part.amount]), [['opening', 500], ['advance', 300]]);
  assert.equal(await shop.balance(), -300);
  assert.equal((await shop.admin.get('/dashboard')).body.toReceive.total, 0);

  const small = await shop.credit(2);
  assert.deepEqual([small.amountPaid, small.remainingAmount], [200, 0]);
  assert.equal(await shop.balance(), -100);
  const large = await shop.credit(5, { amountPaid: 50 });
  assert.deepEqual([large.amountPaid, large.remainingAmount], [150, 350]);
  assert.equal(await shop.balance(), 350);

  // Only money that changed hands is in the cash book and the payment list.
  assert.equal(await shop.cash(), 850);
  const { items } = (await shop.admin.get('/receipts')).body;
  assert.deepEqual(items.map((row) => row.amount).sort((a, b) => a - b), [50, 800]);
  assert.equal((await shop.admin.get('/sales/payments')).body.reduce((sum, row) => sum + row.paymentAmount, 0), 50);
});

test('someone who owes nothing can pay in advance', async () => {
  const shop = await shopWithAdvance();
  const preview = (await shop.staff.post('/receipts/preview', { customerId: shop.customer._id, amount: 50 })).body;
  assert.deepEqual([preview.total, preview.advance, preview.heldAdvance, preview.balanceAfter], [0, 50, 300, -350]);
  await shop.pay({ amount: 50 });
  assert.equal(await shop.balance(), -350);
});

test('cancelling a sale gives the advance back, or moves it to another unpaid sale', async () => {
  const shop = await shopWithAdvance();
  const first = await shop.credit(3);
  const second = await shop.credit(4);
  assert.equal(await shop.balance(), 400);
  await shop.admin.post(`/sales/${first._id}/void`, {});
  assert.equal(await shop.balance(), 100);
  assert.equal((await shop.admin.get(`/sales/${second._id}`)).body.remainingAmount, 100);
  await shop.admin.post(`/sales/${second._id}/void`, {});
  assert.equal(await shop.balance(), -300);
  assert.equal(await shop.cash(), 800);
});

test('a payment can be cancelled only while its advance is unused', async () => {
  const shop = await shopWithAdvance();
  const sale = await shop.credit(1);
  const refused = await shop.admin.post(`/receipts/${shop.receipt._id}/void`, {});
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /already used/);
  assert.equal(await shop.balance(), -200);

  const paid = sale.payments.find((payment) => payment.fromAdvance);
  assert.equal((await shop.admin.post(`/sales/${sale._id}/payments/${paid._id}/void`, {})).status, 400);
  await shop.admin.post(`/sales/${sale._id}/void`, {});
  assert.equal((await shop.admin.post(`/receipts/${shop.receipt._id}/void`, {})).status, 200);
  assert.equal(await shop.balance(), 500);
  assert.equal(await shop.cash(), 0);
});

test('editing a sale keeps the advance right', async () => {
  const shop = await shopWithAdvance();
  const sale = await shop.credit(3);
  const edit = (body) => shop.admin.put(`/sales/${sale._id}`, body);
  const quantity = (value) => ({ items: [{ itemId: shop.item._id, quantity: value }] });
  assert.equal((await edit(quantity(1))).body.sellingTotal, 100);
  assert.equal(await shop.balance(), -200);
  await edit(quantity(6));
  assert.equal(await shop.balance(), 300);
  const other = (await shop.admin.post('/customers', { name: 'Other' })).body;
  assert.equal((await edit({ customerId: other._id })).status, 400);

  // The rest is paid in cash. Only that part is new money.
  const { body: paid } = await edit({ paymentType: 'cash' });
  assert.deepEqual([paid.amountPaid, paid.remainingAmount], [600, 0]);
  assert.equal(await shop.balance(), 0);
  assert.equal(await shop.cash(), 1100);
});

test('cancelling one payment uses the advance for what is owed again', async () => {
  const shop = await createShop(api);
  const customerId = shop.customer._id;
  const { body: old } = await shop.staff.post(`/customers/${customerId}/payments`, { amount: 100 });
  const { body: sale } = await shop.sell({ paymentType: 'credit', amountPaid: 50, items: [{ itemId: shop.item._id, quantity: 1 }] });
  await shop.staff.post('/receipts', { customerId, amount: 1000 });
  const account = async () => {
    const { summary, statement } = (await shop.admin.get(`/customers/${customerId}/account`)).body;
    assert.equal(statement.closingBalance, summary.balance);
    return [summary.totalOutstanding, summary.advance];
  };
  assert.deepEqual(await account(), [0, 550]);

  const { body } = await shop.admin.post(`/sales/${sale._id}/payments/${sale.payments[0]._id}/void`, {});
  assert.deepEqual([body.sale.amountPaid, body.sale.remainingAmount], [100, 0]);
  assert.deepEqual(await account(), [0, 500]);
  const { body: result } = await shop.admin.post(`/customers/${customerId}/payments/${old._id}/void`, {});
  assert.equal(result.customer.openingBalance, 0);
  assert.deepEqual(await account(), [0, 400]);
});

test('an advance clears an old balance that is entered later', async () => {
  const shop = await shopWithAdvance();
  await shop.admin.put(`/customers/${shop.customer._id}`, { openingBalance: 1000 });
  assert.equal(await shop.balance(), 700);
  assert.equal(await shop.cash(), 800);
});

test('the backfill script does not count an advance twice', async () => {
  const shop = await shopWithAdvance();
  await shop.credit(2);
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/backfill-ledger.js', '--decisions=/nonexistent.json'], { env: process.env }).catch((error) => error);
  const mine = JSON.parse(stdout).find((row) => row.organization === shop.code);
  assert.equal(mine.paymentsWithoutEntry, 0);
});
