import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { createShop, useApi } from './helpers.js';

const api = useApi();

const ok = ({ status, body }) => {
  assert.ok(status < 300, `${status} ${JSON.stringify(body)}`);
  return body;
};
const sum = (rows, name) => rows.reduce((total, row) => total + row[name], 0);

const MARCH = 'from=2026-03-01&to=2026-03-31';
const march = (day, time = '08:00') => `2026-03-${String(day).padStart(2, '0')}T${time}:00Z`;

const period = async (shop, query = MARCH) => ok(await shop.manager.get(`/accounts/period?${query}`));
const spend = async (shop, amount, category, day, extra = {}) =>
  ok(await shop.admin.post('/ledger', { type: 'debit', amount, category, description: category || 'Tea', entryDate: march(day), ...extra }));
const buy = async (shop, body = {}) =>
  ok(await shop.admin.post('/purchases', { warehouseId: shop.warehouse._id, itemId: shop.item._id, quantity: 10, unitPrice: 70, ...body }));

test('the figures for now are the same as on the other screens', async () => {
  const shop = await createShop(api);
  const now = async () => ok(await shop.manager.get('/accounts/now'));
  assert.deepEqual((await now()).stock, { value: 3000, withoutCost: 0 });

  const vendor = ok(await shop.admin.post('/vendors', { name: 'Al-Noor Mills' }));
  ok(await shop.sell({ paymentType: 'credit' }));
  await buy(shop, { paymentType: 'credit', vendorId: vendor._id });
  ok(await shop.admin.post('/supplier-entries', { vendorId: vendor._id, type: 'credit', amount: 45, description: 'Truck fare' }));
  const gift = ok(await shop.admin.post('/items', { name: 'Gift', manufacturingPrice: 0, sellingPrice: 10 }));
  ok(await shop.admin.post('/items', { name: 'Repair', itemType: 'service', manufacturingPrice: 5, sellingPrice: 10 }));
  ok(await shop.admin.post('/stock/adjust', { warehouseId: shop.warehouse._id, itemId: gift._id, type: 'IN', quantity: 3 }));

  const figures = await now();
  const home = ok(await shop.admin.get('/dashboard'));
  assert.deepEqual(figures.toReceive, { total: 1000, customers: 1 });
  assert.deepEqual([figures.toReceive, figures.toPay], [home.toReceive, home.toPay]);
  assert.equal(figures.toPay.total, sum(ok(await shop.admin.get('/purchases/suppliers')), 'owed'));
  // 45 left and 10 bought, all at the latest cost of 70.
  assert.deepEqual(figures.stock, { value: 3850, withoutCost: 1 });

  assert.equal(figures.drawer, null);
  ok(await shop.manager.post('/closings', { counted: 2000, takenOut: 500 }));
  ok(await shop.sell());
  assert.equal((await now()).drawer.expected, 2000);
  assert.equal((await now()).drawer.expected, ok(await shop.manager.get('/closings/current')).expected);
});

test('only what was typed in as an expense lowers the profit', async () => {
  const shop = await createShop(api);
  const vendor = ok(await shop.admin.post('/vendors', { name: 'Al-Noor Mills' }));
  ok(await shop.sell({ soldAt: march(5) }));
  assert.equal((await period(shop)).profitAfterExpenses, 200);

  await spend(shop, 30, 'rent', 6);
  await spend(shop, 50, 'Rent', 7);
  await spend(shop, 20, '', 8);
  await spend(shop, 1000, 'Owner took money', 9);
  ok(await shop.admin.post('/ledger', { type: 'credit', amount: 400, description: 'Owner added cash', entryDate: march(9) }));
  const mistake = await spend(shop, 999, 'Salary', 10);
  ok(await shop.admin.post(`/ledger/${mistake._id}/void`, { reason: 'Mistake' }));
  await spend(shop, 5, 'Rent', 1, { entryDate: '2026-04-02T08:00:00Z' });

  await buy(shop, { purchasedAt: march(11) });
  ok(await shop.admin.post('/supplier-entries', { vendorId: vendor._id, type: 'debit', amount: 100, description: 'Paid', withMoney: true, entryDate: march(12) }));
  ok(await shop.admin.post('/entries', { customerId: shop.customer._id, type: 'debit', amount: 150, description: 'Loan', withMoney: true, entryDate: march(13) }));

  const result = await period(shop);
  assert.deepEqual(result.expenses, { total: 100, kinds: [{ kind: 'Rent', total: 80 }, { kind: null, total: 20 }] });
  assert.equal(result.ownerTook, 1000);
  assert.equal(result.profitAfterExpenses, 100);
  assert.deepEqual(result.cash, { in: 900, out: 2050 });

  // Tapping an expense opens the cash book on the entries behind it.
  const behind = async (kind) => ok(await shop.admin.get(`/ledger?${MARCH}&kind=${kind}`)).map((entry) => entry.amount);
  assert.deepEqual(await behind('RENT'), [50, 30]);
  assert.deepEqual(await behind('none'), [20]);
  assert.equal(ok(await shop.admin.get(`/ledger/profit/summary?${MARCH}&kind=rent`)).debitTotal, 80);
});

test('entries from before the app marked its own are told apart', async () => {
  const shop = await createShop(api);
  await buy(shop, { purchasedAt: march(3) });
  await spend(shop, 60, 'Rent', 4);
  await spend(shop, 0, '', 5, { itemId: shop.item._id, quantity: 2, unitPrice: 70 });
  const organization = new mongoose.Types.ObjectId(shop.organization._id || shop.organization.id);
  const { modifiedCount } = await mongoose.model('LedgerEntry').updateMany({ organization }, { $unset: { source: 1 } });
  assert.equal(modifiedCount, 3);

  const { expenses, cash } = await period(shop);
  assert.deepEqual(expenses, { total: 60, kinds: [{ kind: 'Rent', total: 60 }] });
  assert.equal(cash.out, 700 + 60 + 140);
});

test('the charts cover every day and add up to the totals', async () => {
  const shop = await createShop(api);
  ok(await shop.sell({ soldAt: march(5) }));
  ok(await shop.sell({ soldAt: march(5, '18:59'), paymentType: 'credit', amountPaid: 120 }));
  // Half past midnight on 6 March and on 1 April in the shop.
  ok(await shop.sell({ soldAt: march(5, '19:30') }));
  ok(await shop.sell({ soldAt: march(31, '19:30') }));
  await spend(shop, 70, 'Transport', 20);

  const result = await period(shop);
  const { unit, rows } = result.chart;
  assert.equal(unit, 'day');
  assert.deepEqual([rows.length, rows[0].date, rows[30].date], [31, '2026-03-01', '2026-03-31']);
  assert.deepEqual(rows[4], { date: '2026-03-05', sales: 1000, profit: 400, in: 620, out: 0 });
  assert.equal(rows[5].sales, 500);
  assert.deepEqual(rows[6], { date: '2026-03-07', sales: 0, profit: 0, in: 0, out: 0 });

  const sales = ok(await shop.admin.get(`/sales/profit/summary?${MARCH}`));
  const cash = ok(await shop.admin.get(`/ledger/profit/summary?${MARCH}`));
  assert.deepEqual(result.sales, sales);
  assert.deepEqual([sum(rows, 'sales'), sum(rows, 'profit')], [sales.sellingTotal, sales.profit]);
  assert.deepEqual([sum(rows, 'in'), sum(rows, 'out')], [cash.creditTotal, cash.debitTotal]);
  assert.deepEqual(result.cash, { in: cash.creditTotal, out: cash.debitTotal });

  const months = (await period(shop, 'from=2026-03-01&to=2026-04-01')).chart;
  assert.deepEqual([months.unit, months.rows.map((row) => [row.date, row.sales])], ['month', [['2026-03', 1500], ['2026-04', 500]]]);
  // From the 31st, no month may be skipped.
  const short = (await period(shop, 'from=2025-12-31&to=2026-04-30')).chart.rows.map((row) => row.date);
  assert.deepEqual(short, ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04']);
});

test('very long periods stay readable, and start where the records do', async () => {
  const shop = await createShop(api);
  const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
  const nothing = (await period(shop, '')).chart;
  assert.deepEqual([nothing.unit, nothing.rows.map((row) => row.date)], ['day', [today]]);
  assert.deepEqual((await period(shop, 'from=0002-01-01&to=2099-12-31')).chart.rows.map((row) => row.date), [today]);

  ok(await shop.sell({ soldAt: '2019-07-10T08:00:00Z' }));
  ok(await shop.sell({ soldAt: march(5) }));
  for (const query of ['', 'from=0002-01-01&to=2099-12-31']) {
    const { unit, rows } = (await period(shop, query)).chart;
    assert.deepEqual([unit, rows[0].date, rows[rows.length - 1].date], ['year', '2019', today.slice(0, 4)]);
    assert.equal(sum(rows, 'sales'), 1000);
  }
  assert.deepEqual((await period(shop, 'from=2026-03-31&to=2026-03-01')).chart.rows, []);
});

test('staff cannot open accounts, and shops never see each other', async () => {
  const shop = await createShop(api);
  ok(await shop.sell({ soldAt: march(5) }));
  await spend(shop, 70, 'Rent', 6);
  for (const path of ['/accounts/now', `/accounts/period?${MARCH}`]) assert.equal((await shop.staff.get(path)).status, 403);

  const other = await createShop(api, { stock: 0 });
  const result = await period(other);
  assert.deepEqual([result.sales.totalSales, result.expenses.total, result.cash.in, sum(result.chart.rows, 'sales')], [0, 0, 0, 0]);
  assert.deepEqual(ok(await other.admin.get('/accounts/now')).stock, { value: 0, withoutCost: 0 });
});
