import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShop, useApi } from './helpers.js';

const api = useApi();

const day = (number) => new Date(Date.UTC(2026, 0, number, 7)).toISOString();

/** Hassan owes 500 from before the app. */
async function shopWithEntries() {
  const shop = await createShop(api);
  const customerId = shop.customer._id;
  const ok = ({ status, body }) => {
    assert.ok(status < 300, `${status}: ${JSON.stringify(body)}`);
    return body;
  };
  const add = (type, amount, body = {}, user = shop.admin) =>
    user.post('/entries', { customerId, type, amount, description: `Test ${type}`, ...body });
  const debit = async (amount, body) => ok(await add('debit', amount, body));
  const credit = async (amount, body) => ok(await add('credit', amount, body));
  const cancel = (entry, user = shop.admin) => user.post(`/entries/${entry._id}/void`, {});
  const account = async () => ok(await shop.admin.get(`/customers/${customerId}/account`));
  const balance = async () => {
    const { summary, statement } = await account();
    const row = ok(await shop.admin.get('/customers/balances')).find((customer) => customer.customerId === customerId);
    // The list, the account, the statement and the payment form must always agree.
    assert.equal(row.total, summary.balance);
    assert.equal(statement.closingBalance, summary.balance);
    const preview = await shop.staff.post('/receipts/preview', { customerId });
    if (preview.status === 200) assert.equal(preview.body.balanceAfter, summary.balance);
    assert.ok(!(summary.advance > 0 && summary.totalOutstanding > 0), 'an advance and dues at the same time');
    return summary.balance;
  };
  const cash = async () => {
    const { creditTotal, debitTotal } = ok(await shop.admin.get('/ledger/profit/summary'));
    return [creditTotal, debitTotal];
  };
  const pay = async (amount, body = {}) => ok(await shop.staff.post('/receipts', { customerId, amount, ...body }));
  const sellOnCredit = async (quantity, body = {}) =>
    ok(await shop.sell({ paymentType: 'credit', items: [{ itemId: shop.item._id, quantity }], ...body }));
  const saleOf = async (sale) => ok(await shop.admin.get(`/sales/${sale._id}`));
  return { ...shop, ok, customerId, add, debit, credit, cancel, account, balance, cash, pay, sellOnCredit, saleOf };
}

test('a debit makes the customer owe more without a sale', async () => {
  const shop = await shopWithEntries();
  await shop.debit(200, { description: 'Carriage' });
  assert.equal(await shop.balance(), 700);
  // No money moved, and nothing was sold.
  assert.deepEqual(await shop.cash(), [0, 0]);
  const { sellingTotal, profit } = shop.ok(await shop.admin.get('/sales/profit/summary'));
  assert.deepEqual([sellingTotal, profit], [0, 0]);
  assert.equal(shop.ok(await shop.admin.get('/dashboard')).toReceive.total, 700);

  const { statement } = await shop.account();
  assert.equal(statement.startingBalance, 500);
  assert.deepEqual(
    statement.lines.map((line) => [line.kind, line.type, line.description, line.charge, line.paid, line.balance]),
    [['entry', 'debit', 'Carriage', 200, 0, 700]]
  );
});

test('money given to a customer is also in the cash book, until the entry is cancelled', async () => {
  const shop = await shopWithEntries();
  const entry = await shop.debit(300, { description: 'Loan', moneyGiven: true, method: 'bank' });
  assert.equal(await shop.balance(), 800);
  assert.deepEqual(await shop.cash(), [0, 300]);
  const [cashEntry] = await shop.ledger();
  assert.deepEqual([cashEntry.type, cashEntry.method, cashEntry.linkedCustomer], ['debit', 'bank', shop.customerId]);
  assert.match(cashEntry.description, /Hassan: Loan/);
  // It follows the entry, so it cannot be changed on its own.
  assert.equal((await shop.admin.post(`/ledger/${cashEntry._id}/void`, {})).status, 400);

  shop.ok(await shop.cancel(entry));
  assert.equal(await shop.balance(), 500);
  assert.deepEqual(await shop.cash(), [0, 0]);
});

test('a payment clears the old balance, sales and debits in order of date', async () => {
  const shop = await shopWithEntries();
  const late = await shop.sellOnCredit(3, { soldAt: day(9) });
  const entry = await shop.debit(200, { entryDate: day(5) });
  const receipt = await shop.pay(800);
  assert.deepEqual(receipt.allocations.map((part) => [part.kind, part.amount]), [['opening', 500], ['entry', 200], ['sale', 100]]);
  assert.equal(await shop.balance(), 200);
  assert.equal((await shop.saleOf(late)).remainingAmount, 200);

  // One payment, although it has three parts.
  const { items } = shop.ok(await shop.admin.get('/receipts'));
  assert.deepEqual(items.map((row) => [row.amount, row.parts.length]), [[800, 3]]);
  const { statement } = await shop.account();
  assert.deepEqual(statement.lines.map((line) => line.kind), ['entry', 'sale', 'payment']);

  const refused = await shop.cancel(entry);
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /Cancel that payment first/);
  shop.ok(await shop.admin.post(`/receipts/${receipt._id}/void`, {}));
  assert.equal(await shop.balance(), 1000);
  shop.ok(await shop.cancel(entry));
  assert.equal(await shop.balance(), 800);
  assert.deepEqual(await shop.cash(), [0, 0]);
});

test('a payment can be split by hand onto a debit', async () => {
  const shop = await shopWithEntries();
  const entry = await shop.debit(200);
  const receipt = await shop.pay(150, { allocations: [{ kind: 'opening', amount: 0 }, { kind: 'entry', entry: entry._id, amount: 150 }] });
  assert.deepEqual(receipt.allocations.map((part) => [part.kind, part.entry, part.amount]), [['entry', entry._id, 150]]);
  const { split } = shop.ok(await shop.staff.post('/receipts/preview', { customerId: shop.customerId }));
  assert.deepEqual(split.map((due) => [due.kind, due.due]), [['opening', 500], ['entry', 50]]);
  assert.equal(await shop.balance(), 550);
});

test('a credit makes the customer owe less, and no money is recorded', async () => {
  const shop = await shopWithEntries();
  const sale = await shop.sellOnCredit(3);
  await shop.credit(600, { description: 'Damaged goods' });
  assert.equal(await shop.balance(), 200);
  assert.equal((await shop.saleOf(sale)).remainingAmount, 200);
  assert.deepEqual(await shop.cash(), [0, 0]);
  assert.deepEqual(shop.ok(await shop.admin.get('/receipts')).items, []);
  const { statement } = await shop.account();
  assert.deepEqual(statement.lines.map((line) => [line.kind, line.charge, line.paid]), [['sale', 300, 0], ['entry', 0, 600]]);

  // More than what is owed is kept for the next credit sale or debit.
  await shop.credit(500);
  assert.equal(await shop.balance(), -300);
  await shop.debit(100);
  assert.equal(await shop.balance(), -200);
  await shop.sellOnCredit(3);
  assert.equal(await shop.balance(), 100);
});

test('cancelling a credit makes the customer owe it again, even after it was used', async () => {
  const shop = await shopWithEntries();
  const sale = await shop.sellOnCredit(3);
  const entry = await shop.debit(100);
  const first = await shop.credit(850);
  const second = await shop.credit(100);
  assert.equal(await shop.balance(), -50);

  shop.ok(await shop.cancel(first));
  assert.equal(await shop.balance(), 800);
  assert.equal((await shop.cancel(first)).status, 400);
  shop.ok(await shop.cancel(second));
  assert.equal(await shop.balance(), 900);
  assert.deepEqual([(await shop.saleOf(sale)).remainingAmount, (await shop.account()).summary.openingBalance], [300, 500]);

  // Nothing is paid any more, so the debit and the sale can be cancelled too.
  shop.ok(await shop.cancel(entry));
  shop.ok(await shop.admin.post(`/sales/${sale._id}/void`, {}));
  assert.equal(await shop.balance(), 500);
});

test('cancelling a credit leaves money the customer really paid alone', async () => {
  const shop = await shopWithEntries();
  await shop.pay(700);
  const credit = await shop.credit(100);
  assert.equal(await shop.balance(), -300);
  const sale = await shop.sellOnCredit(4);
  assert.equal(await shop.balance(), 100);
  shop.ok(await shop.cancel(credit));
  assert.equal(await shop.balance(), 200);
  assert.deepEqual([(await shop.saleOf(sale)).amountPaid, (await shop.saleOf(sale)).remainingAmount], [200, 200]);
  assert.deepEqual(await shop.cash(), [700, 0]);
});

test('a credit used on a sale that is now paid in full cannot be cancelled', async () => {
  const shop = await shopWithEntries();
  await shop.pay(500);
  const credit = await shop.credit(100);
  const sale = await shop.sellOnCredit(3);
  shop.ok(await shop.admin.put(`/sales/${sale._id}`, { paymentType: 'cash' }));
  const refused = await shop.cancel(credit);
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /changed to Cash/);
  assert.equal(await shop.balance(), 0);
  assert.deepEqual(await shop.cash(), [700, 0]);
});

test('a debit paid from the advance can be cancelled, and the advance comes back', async () => {
  const shop = await shopWithEntries();
  const receipt = await shop.pay(800);
  const entry = await shop.debit(200);
  assert.equal(await shop.balance(), -100);
  assert.equal((await shop.admin.post(`/receipts/${receipt._id}/void`, {})).status, 400);
  shop.ok(await shop.cancel(entry));
  assert.equal(await shop.balance(), -300);
  shop.ok(await shop.admin.post(`/receipts/${receipt._id}/void`, {}));
  assert.equal(await shop.balance(), 500);
});

test('only admins and managers of the shop add and cancel entries', async () => {
  const shop = await shopWithEntries();
  const other = await createShop(api);
  assert.equal((await shop.add('debit', 100, {}, shop.staff)).status, 403);
  assert.equal((await shop.add('debit', 100, {}, other.admin)).status, 404);
  const entry = shop.ok(await shop.add('debit', 100, {}, shop.manager));
  assert.equal(entry.addedBy, 'Manager');
  assert.equal((await shop.cancel(entry, shop.staff)).status, 403);
  assert.equal((await shop.cancel(entry, other.admin)).status, 404);
  assert.equal(await shop.balance(), 600);
  shop.ok(await shop.cancel(entry, shop.manager));
  assert.equal(await shop.balance(), 500);
});

test('a wrong entry is refused, and a double tap is saved once', async () => {
  const shop = await shopWithEntries();
  assert.equal((await shop.add('debit', 0)).status, 400);
  assert.equal((await shop.add('debit', -5)).status, 400);
  assert.equal((await shop.add('loan', 5)).status, 400);
  assert.equal((await shop.add('debit', 5, { description: ' ' })).status, 400);
  assert.equal((await shop.add('debit', 5, { customerId: undefined })).status, 400);
  assert.equal((await shop.add('credit', 5, { moneyGiven: true })).status, 400);
  const twice = await Promise.all([1, 2].map(() => shop.add('credit', 50, { clientRequestId: 'tap' })));
  assert.equal(shop.ok(twice[0])._id, shop.ok(twice[1])._id);
  assert.equal(await shop.balance(), 450);
});

test('a customer with an unpaid debit cannot be deleted, and comes back when one is owed again', async () => {
  const shop = await shopWithEntries();
  const remove = () => shop.admin.post(`/deleted/customer/${shop.customerId}`, {});
  await shop.pay(500);
  await shop.debit(100);
  assert.equal((await remove()).status, 400);
  const credit = await shop.credit(100);
  shop.ok(await remove());
  assert.equal((await shop.add('debit', 5)).status, 400);
  shop.ok(await shop.cancel(credit));
  assert.equal(await shop.balance(), 100);
  assert.equal((await shop.account()).customer.deletedAt, undefined);
});
