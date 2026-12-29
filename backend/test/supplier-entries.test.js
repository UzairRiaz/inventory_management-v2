import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createShop, useApi } from './helpers.js';

const api = useApi();

const day = (number) => new Date(Date.UTC(2026, 0, number, 7)).toISOString();

const ok = ({ status, body }) => {
  assert.ok(status < 300, `${status}: ${JSON.stringify(body)}`);
  return body;
};

/** A shop with one supplier, Mill, whom nothing is owed. */
async function shopWithSupplier() {
  const shop = await createShop(api);
  const mill = ok(await shop.admin.post('/vendors', { name: 'Mill' }));
  const add = (type, amount, body = {}, user = shop.admin) =>
    user.post('/supplier-entries', { vendorId: mill._id, type, amount, description: `Test ${type}`, ...body });
  const debit = async (amount, body) => ok(await add('debit', amount, body));
  const credit = async (amount, body) => ok(await add('credit', amount, body));
  const pay = (amount, body) => debit(amount, { withMoney: true, description: '', ...body });
  const cancel = (entry, user = shop.admin) => user.post(`/supplier-entries/${entry._id}/void`, {});
  /** An unpaid purchase of `total`. */
  const buy = async (total, body = {}) =>
    ok(
      await shop.admin.post('/purchases', {
        warehouseId: shop.warehouse._id,
        itemId: shop.item._id,
        quantity: total / 100,
        unitPrice: 100,
        paymentType: 'credit',
        vendorId: mill._id,
        ...body,
      })
    );
  const dueOn = async (purchase) => ok(await shop.admin.get(`/purchases/${purchase._id}`)).remainingAmount;
  const owed = async () => {
    const rows = ok(await shop.admin.get('/purchases/suppliers'));
    const row = rows.find((supplier) => supplier.vendorId === mill._id);
    const unpaid = ok(await shop.admin.get('/purchases?filter=unpaid')).reduce((sum, purchase) => sum + purchase.remainingAmount, 0);
    const entries = ok(await shop.admin.get(`/supplier-entries?vendorId=${mill._id}`)).reduce((sum, entry) => sum + entry.remainingAmount, 0);
    // The supplier list, the unpaid records and the totals must always agree.
    assert.equal(rows.reduce((sum, supplier) => sum + Math.max(0, supplier.owed), 0), unpaid + entries);
    assert.equal(ok(await shop.admin.get('/dashboard')).toPay.total, unpaid + entries);
    assert.equal(ok(await shop.admin.get('/purchases/summary')).totalToPay, unpaid + entries);
    return row.owed;
  };
  const cash = async () => {
    const { creditTotal, debitTotal } = ok(await shop.admin.get('/ledger/profit/summary'));
    return [creditTotal, debitTotal];
  };
  return { ...shop, mill, add, debit, credit, pay, cancel, buy, dueOn, owed, cash };
}

test('a credit makes us owe a supplier more without a purchase', async () => {
  const shop = await shopWithSupplier();
  const entry = await shop.credit(300, { description: 'Truck fare' });
  assert.equal(await shop.owed(), 300);
  assert.deepEqual(await shop.cash(), [0, 0]);
  const [listed] = ok(await shop.admin.get(`/supplier-entries?vendorId=${shop.mill._id}`));
  assert.deepEqual([listed.description, listed.type, listed.amount, listed.addedBy], ['Truck fare', 'credit', 300, 'Admin']);
  ok(await shop.cancel(entry));
  assert.equal(await shop.owed(), 0);
  assert.deepEqual(ok(await shop.admin.get('/supplier-entries')), []);
});

test('a debit clears purchases and credits in order of date, and the rest is an advance', async () => {
  const shop = await shopWithSupplier();
  const late = await shop.buy(500, { purchasedAt: day(9) });
  await shop.credit(200, { entryDate: day(5) });
  const early = await shop.buy(100, { purchasedAt: day(2) });
  await shop.debit(400, { description: 'Goods returned' });
  assert.deepEqual([await shop.dueOn(early), await shop.dueOn(late)], [0, 400]);
  assert.equal(await shop.owed(), 400);
  assert.deepEqual(await shop.cash(), [0, 0]);

  await shop.debit(1000);
  assert.equal(await shop.owed(), -600);
  // The next unpaid purchase uses it. One that is paid at once does not.
  const next = await shop.buy(700);
  assert.deepEqual([next.paidAmount, next.remainingAmount], [600, 100]);
  assert.equal(await shop.owed(), 100);
  await shop.debit(300);
  await shop.buy(100, { paymentType: 'cash' });
  assert.equal(await shop.owed(), -200);
  assert.deepEqual(await shop.cash(), [0, 100]);
});

test('one payment to a supplier covers several purchases and is in the cash book once', async () => {
  const shop = await shopWithSupplier();
  const first = await shop.buy(300, { purchasedAt: day(1) });
  const second = await shop.buy(400, { purchasedAt: day(2) });
  const payment = await shop.pay(500, { method: 'bank' });
  assert.equal(payment.description, 'Payment');
  assert.deepEqual([await shop.dueOn(first), await shop.dueOn(second)], [0, 200]);
  assert.deepEqual(await shop.cash(), [0, 500]);
  const [entry] = await shop.ledger();
  assert.deepEqual([entry.description, entry.method, entry.linkedVendor], ['Payment to Mill', 'bank', shop.mill._id]);
  assert.equal((await shop.admin.post(`/ledger/${entry._id}/void`, {})).status, 400);

  // The rest can still be paid on the purchase itself.
  ok(await shop.admin.post(`/purchases/${second._id}/payments`, { amount: 200 }));
  assert.equal(await shop.owed(), 0);
  ok(await shop.cancel(payment));
  assert.equal(await shop.owed(), 500);
  assert.deepEqual([await shop.dueOn(first), await shop.dueOn(second)], [300, 200]);
  assert.deepEqual(await shop.cash(), [0, 200]);
});

test('money from a supplier is money in', async () => {
  const shop = await shopWithSupplier();
  const loan = await shop.credit(900, { withMoney: true, description: 'Loan' });
  assert.equal(await shop.owed(), 900);
  assert.deepEqual(await shop.cash(), [900, 0]);
  assert.equal((await shop.ledger())[0].description, 'Received from Mill: Loan');
  await shop.pay(900);
  assert.deepEqual(await shop.cash(), [900, 900]);
  // Cancelling what was paid off leaves the payment as an advance.
  ok(await shop.cancel(loan));
  assert.equal(await shop.owed(), -900);
  assert.deepEqual(await shop.cash(), [0, 900]);
});

test('cancelling a debit makes us owe it again, and other debits stay used', async () => {
  const shop = await shopWithSupplier();
  const first = await shop.debit(300);
  const second = await shop.debit(200);
  const purchase = await shop.buy(400);
  assert.equal(await shop.owed(), -100);
  ok(await shop.cancel(first));
  assert.equal(await shop.owed(), 200);
  assert.equal(await shop.dueOn(purchase), 200);
  assert.equal((await shop.cancel(first)).status, 400);
  ok(await shop.cancel(second));
  assert.equal(await shop.dueOn(purchase), 400);
});

test('cancelling or changing a purchase keeps the supplier account right', async () => {
  const shop = await shopWithSupplier();
  await shop.debit(300);
  const first = await shop.buy(200);
  const second = await shop.buy(400);
  assert.equal(await shop.owed(), 300);

  const { payments } = ok(await shop.admin.get(`/purchases/${first._id}`));
  assert.deepEqual([payments.length, payments[0].fromAdvance], [1, true]);
  const refused = await shop.admin.post(`/purchases/${first._id}/payments/${payments[0]._id}/void`, {});
  assert.match(refused.body.message, /Cancel the debit entry/);
  const other = ok(await shop.admin.post('/vendors', { name: 'Other' }));
  assert.equal((await shop.admin.put(`/purchases/${first._id}`, { vendorId: other._id })).status, 400);
  assert.equal((await shop.admin.put(`/purchases/${first._id}`, { vendorId: null })).status, 400);
  assert.equal(ok(await shop.admin.put(`/purchases/${first._id}`, { note: 'Checked', vendorId: shop.mill._id })).note, 'Checked');

  // What the cancelled purchase used moves to the other one.
  ok(await shop.admin.post(`/purchases/${first._id}/void`, {}));
  assert.equal(await shop.dueOn(second), 100);
  assert.equal(await shop.owed(), 100);
  ok(await shop.admin.post(`/purchases/${second._id}/void`, {}));
  assert.equal(await shop.owed(), -300);
  assert.deepEqual(await shop.cash(), [0, 0]);
});

test('cancelling a payment on a purchase uses the advance instead', async () => {
  const shop = await shopWithSupplier();
  const purchase = await shop.buy(300);
  const { payments } = ok(await shop.admin.post(`/purchases/${purchase._id}/payments`, { amount: 300 }));
  await shop.debit(500);
  const { purchase: after } = ok(await shop.admin.post(`/purchases/${purchase._id}/payments/${payments[0]._id}/void`, {}));
  assert.deepEqual([after.paidAmount, after.remainingAmount], [300, 0]);
  assert.equal(await shop.owed(), -200);
});

test('purchases that only have the name of the supplier are covered too', async () => {
  const shop = await shopWithSupplier();
  const typed = await shop.buy(300, { vendorId: undefined, supplier: 'mill' });
  const stranger = await shop.buy(100, { vendorId: undefined, supplier: 'Millers' });
  assert.equal(await shop.owed(), 300);
  await shop.debit(200);
  assert.deepEqual([await shop.dueOn(typed), await shop.dueOn(stranger)], [100, 100]);
  assert.equal(await shop.owed(), 100);

  // It stays theirs after they are renamed, so cancelling gives the money back to them.
  ok(await shop.admin.put(`/vendors/${shop.mill._id}`, { name: 'New Mill' }));
  ok(await shop.admin.post(`/purchases/${typed._id}/void`, {}));
  assert.equal(await shop.owed(), -200);
  // A new name can also match older purchases.
  ok(await shop.admin.put(`/vendors/${shop.mill._id}`, { name: 'Millers' }));
  assert.equal(await shop.dueOn(stranger), 0);
  assert.equal(await shop.owed(), -100);
});

test('a supplier with an advance cannot be deleted, and comes back when a balance returns', async () => {
  const shop = await shopWithSupplier();
  const remove = () => shop.admin.post(`/deleted/supplier/${shop.mill._id}`, {});
  const debit = await shop.debit(100);
  assert.match((await remove()).body.message, /advance of Rs 100 with Mill/);
  const purchase = await shop.buy(100);
  ok(await remove());
  assert.equal((await shop.add('credit', 5)).status, 400);
  ok(await shop.admin.post(`/purchases/${purchase._id}/void`, {}));
  assert.equal(await shop.owed(), -100);
  ok(await shop.cancel(debit));
  ok(await remove());
});

test('only admins and managers of the shop use supplier entries, and mistakes are refused', async () => {
  const shop = await shopWithSupplier();
  const other = await createShop(api);
  assert.equal((await shop.add('credit', 100, {}, shop.staff)).status, 403);
  assert.equal((await shop.staff.get('/supplier-entries')).status, 403);
  assert.equal((await shop.add('credit', 100, {}, other.admin)).status, 404);
  const entry = ok(await shop.add('credit', 100, {}, shop.manager));
  assert.equal((await shop.cancel(entry, shop.staff)).status, 403);
  assert.equal((await shop.cancel(entry, other.admin)).status, 404);
  assert.deepEqual(ok(await other.admin.get(`/supplier-entries?vendorId=${shop.mill._id}`)), []);

  for (const [type, amount, body] of [
    ['debit', 0],
    ['debit', -1],
    ['loan', 5],
    ['debit', 5, { description: ' ' }],
    ['credit', 5, { withMoney: true, description: '' }],
    ['debit', 5, { vendorId: undefined }],
    ['debit', 5, { withMoney: true, method: 'gold' }],
  ]) {
    assert.equal((await shop.add(type, amount, body)).status, 400);
  }
  const twice = await Promise.all([1, 2].map(() => shop.add('credit', 50, { clientRequestId: 'tap' })));
  assert.equal(ok(twice[0])._id, ok(twice[1])._id);
  assert.equal(await shop.owed(), 150);
});

test('the backfill script does not count what was paid from the account', async () => {
  const shop = await shopWithSupplier();
  await shop.buy(300);
  await shop.pay(300);
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/backfill-ledger.js', '--decisions=/nonexistent.json'], { env: process.env }).catch((error) => error);
  const mine = JSON.parse(stdout).find((row) => row.organization === shop.code);
  assert.equal(mine.paymentsWithoutEntry, 0);
});
