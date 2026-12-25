import { after, before } from 'node:test';
import mongoose from 'mongoose';
import supertest from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

export const PASSWORD = 'correct-horse';

/** Starts a throwaway database and API for one test file. */
export function useApi() {
  const context = {};
  let replSet;

  before(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    Object.assign(process.env, {
      MONGODB_URI: replSet.getUri('inventory_test'),
      JWT_SECRET: 'test-secret',
      SUPERADMIN_EMAIL: 'super@test.dev',
      SUPERADMIN_PASSWORD: PASSWORD,
    });

    const { getApp } = await import('../src/app.js');
    const app = await getApp();
    app.set('env', 'test');
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
    context.http = supertest(app);
    context.super = (await login(context.http, '/api/auth/superadmin/login', { email: 'super@test.dev' })).body.token;
  });

  after(async () => {
    await mongoose.disconnect();
    await replSet?.stop();
  });

  return context;
}

const login = (http, path, body) => http.post(path).send({ password: PASSWORD, ...body });

export function client(http, token) {
  const call = (method) => async (path, body) => {
    const response = await http[method](`/api${path}`).set('authorization', `Bearer ${token}`).send(body);
    return { status: response.status, body: response.body };
  };
  return { token, get: call('get'), post: call('post'), put: call('put'), delete: call('delete') };
}

let counter = 0;

/** A separate organization with one login per role, a warehouse, an item and stock. */
export async function createShop({ http, super: superToken }, { stock = 50 } = {}) {
  counter += 1;
  const code = `ORG${counter}`;
  const created = await client(http, superToken).post('/superadmin/organizations/with-admin', {
    organizationName: `Shop ${counter}`,
    organizationCode: code,
    adminName: 'Admin',
    adminEmail: 'admin@test.dev',
    adminPassword: PASSWORD,
  });

  const signIn = async (email) => {
    const response = await login(http, '/api/auth/organization/login', { organizationCode: code, email });
    return client(http, response.body.token);
  };

  const admin = await signIn('admin@test.dev');
  await admin.post('/users', { name: 'Staff', email: 'staff@test.dev', password: PASSWORD, role: 'staff' });
  await admin.post('/users', { name: 'Manager', email: 'manager@test.dev', password: PASSWORD, role: 'manager' });

  const warehouse = (await admin.post('/warehouses', { name: 'Shop' })).body;
  const item = (await admin.post('/items', { name: 'Towel', manufacturingPrice: 60, sellingPrice: 100 })).body;
  const customer = (await admin.post('/customers', { name: 'Hassan', openingBalance: 500 })).body;
  if (stock) {
    await admin.post('/stock/adjust', { warehouseId: warehouse._id, itemId: item._id, type: 'IN', quantity: stock });
  }

  return {
    code,
    organization: created.body.organization,
    admin,
    staff: await signIn('staff@test.dev'),
    manager: await signIn('manager@test.dev'),
    warehouse,
    item,
    customer,
    signIn,
    stockOf: async (target = item) => {
      const rows = (await admin.get('/stock')).body;
      return rows.filter((row) => row.item._id === target._id).reduce((sum, row) => sum + row.quantity, 0);
    },
    ledger: async () => (await admin.get('/ledger')).body,
    sell: (body = {}, user = admin) =>
      user.post('/sales', {
        warehouseId: warehouse._id,
        customerId: customer._id,
        items: [{ itemId: item._id, quantity: 5 }],
        ...body,
      }),
  };
}
