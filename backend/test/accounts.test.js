import assert from 'node:assert/strict';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { createShop, PASSWORD, useApi } from './helpers.js';

const api = useApi();
const loginAs = (shop, email, password = PASSWORD) =>
  api.http.post('/api/auth/organization/login').send({ organizationCode: shop.code, email, password });

test('passwords never reach the activity log or any response', async () => {
  const shop = await createShop(api);
  const logs = await mongoose.connection.collection('activitylogs').find({}).toArray();
  assert.ok(logs.some((log) => log.actionType === 'USER_CREATE'));
  assert.ok(!JSON.stringify(logs).includes(PASSWORD));

  const { body: users } = await shop.manager.get('/users');
  assert.equal(users.length, 3);
  assert.ok(!JSON.stringify(users).match(/passwordHash|\$2[aby]\$/));
});

test('a deactivated user is blocked at once', async () => {
  const shop = await createShop(api);
  const staff = (await shop.admin.get('/users')).body.find((user) => user.role === 'staff');
  assert.equal((await shop.staff.get('/customers')).status, 200);

  await shop.admin.put(`/users/${staff._id}`, { isActive: false });
  assert.equal((await shop.staff.get('/customers')).status, 401);
  assert.equal((await loginAs(shop, 'staff@test.dev')).status, 401);
});

test('a password reset ends old sessions, and admins cannot change other admins', async () => {
  const shop = await createShop(api);
  const users = (await shop.admin.get('/users')).body;
  const staff = users.find((user) => user.role === 'staff');
  const admin = users.find((user) => user.role === 'admin');

  await new Promise((resolve) => setTimeout(resolve, 1100)); // tokens are dated to the second
  assert.equal((await shop.admin.post(`/users/${staff._id}/password`, { password: 'short' })).status, 400);
  assert.equal((await shop.admin.post(`/users/${staff._id}/password`, { password: 'a-new-password' })).status, 200);
  assert.equal((await shop.staff.get('/customers')).status, 401);
  assert.equal((await loginAs(shop, 'staff@test.dev', 'a-new-password')).status, 200);
  assert.equal((await shop.admin.put(`/users/${admin._id}`, { isActive: false })).status, 403);
  assert.equal((await shop.manager.post(`/users/${staff._id}/password`, { password: 'a-new-password' })).status, 403);
});

test('users can change their own password and stay logged in', async () => {
  const shop = await createShop(api);
  assert.equal((await shop.staff.post('/auth/change-password', { currentPassword: 'wrong', newPassword: 'another-one' })).status, 400);
  const { status, body } = await shop.staff.post('/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another-one' });
  assert.equal(status, 200);
  const response = await api.http.get('/api/customers').set('authorization', `Bearer ${body.token}`);
  assert.equal(response.status, 200);
});

test('repeated wrong passwords lock the account for a while', async () => {
  const shop = await createShop(api);
  for (let i = 0; i < 8; i += 1) assert.equal((await loginAs(shop, 'staff@test.dev', 'nope')).status, 401);
  assert.equal((await loginAs(shop, 'staff@test.dev')).status, 429);
  assert.equal((await loginAs(shop, 'manager@test.dev')).status, 200);
});

test('one organization cannot see or change another', async () => {
  const [mine, other] = [await createShop(api), await createShop(api)];
  const { body: sale } = await other.sell({ paymentType: 'credit' });
  const { body: users } = await other.admin.get('/users');

  assert.equal((await mine.admin.get('/sales')).body.length, 0);
  for (const [method, path, body] of [
    ['get', `/customers/${other.customer._id}`],
    ['get', `/customers/${other.customer._id}/account`],
    ['put', `/sales/${sale._id}`, { customerName: 'x' }],
    ['delete', `/sales/${sale._id}`],
    ['post', `/sales/${sale._id}/payments`, { amount: 1 }],
    ['post', `/customers/${other.customer._id}/payments`, { amount: 1 }],
    ['put', `/users/${users.find((user) => user.role === 'staff')._id}`, { isActive: false }],
  ]) {
    assert.equal((await mine.admin[method](path, body)).status, 404, `${method} ${path}`);
  }
  assert.equal((await mine.sell({ customerId: other.customer._id })).status, 404);
  assert.equal(await mine.stockOf(), 50);
});

test('opening balance payments are applied once and can be reversed', async () => {
  const shop = await createShop(api);
  const pay = (body) => shop.staff.post(`/customers/${shop.customer._id}/payments`, body);
  const balance = async () => (await shop.admin.get(`/customers/${shop.customer._id}`)).body.openingBalance;

  assert.equal((await pay({ amount: 501 })).status, 400);
  const [first] = await Promise.all([pay({ amount: 200, clientRequestId: 'c' }), pay({ amount: 200, clientRequestId: 'c' })]);
  assert.equal(await balance(), 300);
  assert.equal((await shop.ledger()).length, 1);

  await shop.admin.delete(`/customers/${shop.customer._id}/payments/${first.body._id}`);
  assert.equal(await balance(), 500);
  assert.equal((await shop.ledger()).length, 0);
  assert.equal((await shop.admin.put(`/customers/${shop.customer._id}`, { openingBalance: -5 })).status, 400);
});

test('editing one ledger field keeps the others', async () => {
  const shop = await createShop(api);
  const { body: entry } = await shop.admin.post('/ledger', { type: 'debit', amount: 100, description: 'Rent' });
  const { body } = await shop.admin.put(`/ledger/${entry._id}`, { amount: 120 });
  assert.deepEqual([body.amount, body.description, body.type], [120, 'Rent', 'debit']);
});
