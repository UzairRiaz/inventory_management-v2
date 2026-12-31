// Fills the LOCAL development database with a demo organization.
//
//   npm run seed:demo              create the demo data if it is missing
//   npm run seed:demo -- --reset   wipe the local database and start again
//
// Records are created through the API itself, so they have the same shape as real ones.
import mongoose from 'mongoose';
import { describeDatabase, isLocalDatabase } from '../src/config/db.js';

const uri = process.env.MONGODB_URI;

if (!isLocalDatabase(uri)) {
  const { hosts, name } = describeDatabase(uri);
  console.error(`Refusing to seed: "${name}" on ${hosts.join(', ') || 'an unknown host'} is not a local database.`);
  process.exit(1);
}

const PASSWORD = 'demo1234';
const ORG_CODE = 'DEMO';

const { getApp } = await import('../src/app.js');
const app = await getApp();

if (process.argv.includes('--reset')) {
  // Clears documents but keeps indexes, so a running dev server is unaffected.
  const collections = await mongoose.connection.db.collections();
  await Promise.all(
    collections.filter((c) => c.collectionName !== 'superadmins').map((c) => c.deleteMany({}))
  );
  console.log('Local database cleared.');
}

const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api`;

async function call(method, path, token, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${data.message}`);
  return data;
}

const daysAgo = (days, hour = 11) => {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, 15, 0, 0);
  return date.toISOString();
};

async function seed() {
  const superLogin = await call('POST', '/auth/superadmin/login', null, {
    email: process.env.SUPERADMIN_EMAIL,
    password: process.env.SUPERADMIN_PASSWORD,
  });

  const organizations = await call('GET', '/organizations', superLogin.token);
  if (organizations.some((org) => org.code === ORG_CODE)) {
    console.log('Demo organization already exists. Use --reset to start again.');
    return;
  }

  await call('POST', '/superadmin/organizations/with-admin', superLogin.token, {
    organizationName: 'Demo Traders',
    organizationCode: ORG_CODE,
    adminName: 'Ayesha Admin',
    adminEmail: 'admin@demo.test',
    adminPassword: PASSWORD,
  });

  const { token } = await call('POST', '/auth/organization/login', null, {
    organizationCode: ORG_CODE,
    email: 'admin@demo.test',
    password: PASSWORD,
  });

  await call('POST', '/users', token, { name: 'Moiz Manager', email: 'manager@demo.test', password: PASSWORD, role: 'manager' });
  await call('POST', '/users', token, { name: 'Sana Staff', email: 'staff@demo.test', password: PASSWORD, role: 'staff' });

  const shop = await call('POST', '/warehouses', token, { name: 'Main Shop', location: 'Ground floor' });
  const godown = await call('POST', '/warehouses', token, { name: 'Godown', location: 'Industrial area' });

  const vendors = {};
  for (const [name, phone] of [['Al-Noor Mills', '0300 1112233'], ['City Packaging', '0321 4445566'], ['Faisal Threads', '']]) {
    vendors[name] = await call('POST', '/vendors', token, { name, phone });
  }

  const items = {};
  for (const [name, manufacturingPrice, sellingPrice, tags, reorderLevel] of [
    ['Bath Towel Large', 620, 850, 'towels', 40],
    ['Bath Towel Small', 310, 450, 'towels'],
    ['Bed Sheet King Size', 1850, 2600, 'bedding'],
    ['Bed Sheet Single', 1100, 1550, 'bedding'],
    ['Cushion Cover Set of 5 Embroidered', 900, 1400, 'decor', 10],
    ['Kitchen Cloth Pack', 180, 280, 'kitchen'],
    ['Pillow Cover Pair', 260, 420, 'bedding'],
    ['Table Runner', 380, 600, 'decor', 5],
  ]) {
    items[name] = await call('POST', '/items', token, { name, manufacturingPrice, sellingPrice, tags, reorderLevel });
  }

  for (const [name, manufacturingPrice, sellingPrice] of [['Curtain stitching', 400, 700], ['Home delivery', 0, 250]]) {
    items[name] = await call('POST', '/items', token, { name, itemType: 'service', manufacturingPrice, sellingPrice });
  }

  const buy = (itemName, quantity, unitPrice, days, extra = {}) =>
    call('POST', '/purchases', token, {
      warehouseId: shop._id,
      itemId: items[itemName]._id,
      quantity,
      unitPrice,
      purchasedAt: daysAgo(days),
      ...extra,
    });

  await buy('Bath Towel Large', 120, 600, 58, { supplier: 'Al-Noor Mills' });
  await buy('Bath Towel Small', 150, 300, 58, { supplier: 'Al-Noor Mills' });
  await buy('Bed Sheet King Size', 40, 1800, 45, { supplier: 'Al-Noor Mills', paymentType: 'credit' });
  await buy('Bed Sheet Single', 60, 1100, 45, { warehouseId: godown._id, supplier: 'Al-Noor Mills' });
  await buy('Bed Sheet Single', 15, 1100, 40);
  await buy('Kitchen Cloth Pack', 200, 180, 30);
  await buy('Pillow Cover Pair', 80, 260, 30);
  await buy('Cushion Cover Set of 5 Embroidered', 12, 900, 21);
  await buy('Table Runner', 4, 380, 21);
  const creditPurchase = await buy('Bath Towel Large', 60, 620, 9, { supplier: 'Al-Noor Mills', paymentType: 'credit' });
  await call('POST', `/purchases/${creditPurchase._id}/payments`, token, { amount: 15000, note: 'Bank transfer' });
  await call('POST', '/purchases', token, {
    warehouseId: godown._id,
    purchaseCategory: 'raw_material',
    rawMaterialName: 'Cotton yarn (kg)',
    vendorId: vendors['Faisal Threads']._id,
    quantity: 250,
    unitPrice: 410,
    paymentType: 'credit',
    purchasedAt: daysAgo(14),
  });

  const customers = {};
  for (const [name, phone, address, openingBalance] of [
    ['Bismillah Store', '0300 5551234', 'Model Town, Lahore', 42000],
    ['Hassan Bedding House', '0333 7778899', 'Saddar, Karachi', 0],
    ['Karim & Sons Wholesale Cloth Merchants', '0345 2223344', 'Anarkali, Lahore', 128500],
    ['Madina Home Center', '', 'Rawalpindi', 0],
    ['Noor Hotel', '042 35551212', 'Gulberg, Lahore', 0],
    ['Rehman Garments', '0301 9090909', '', 7500],
  ]) {
    customers[name] = await call('POST', '/customers', token, { name, phone, address, openingBalance });
  }

  const sell = (customer, lines, days, extra = {}) =>
    call('POST', '/sales', token, {
      warehouseId: shop._id,
      ...(customers[customer] ? { customerId: customers[customer]._id } : { customerName: customer }),
      items: lines.map(([itemName, quantity, unitSellingPrice]) => ({ itemId: items[itemName]._id, quantity, unitSellingPrice })),
      soldAt: daysAgo(days),
      ...extra,
    });

  const first = await sell('Bismillah Store', [['Bath Towel Large', 20], ['Bath Towel Small', 24]], 40, { paymentType: 'credit' });
  await sell('Karim & Sons Wholesale Cloth Merchants', [['Bed Sheet King Size', 10, 2500], ['Pillow Cover Pair', 20]], 33, {
    paymentType: 'credit',
    amountPaid: 10000,
  });
  await sell('Noor Hotel', [['Bath Towel Large', 30, 820], ['Bed Sheet Single', 6]], 26);
  await sell('Hassan Bedding House', [['Bed Sheet King Size', 8]], 19, { paymentType: 'credit' });
  await sell('Walk-in customer', [['Kitchen Cloth Pack', 3], ['Table Runner', 1]], 12);
  await sell('Bismillah Store', [['Cushion Cover Set of 5 Embroidered', 4]], 8, { paymentType: 'credit', amountPaid: 2000 });
  await sell('Rehman Garments', [['Kitchen Cloth Pack', 25, 260]], 5, { paymentType: 'credit' });
  await sell('Madina Home Center', [['Bath Towel Small', 12], ['Pillow Cover Pair', 6]], 2);
  await sell('Noor Hotel', [['Curtain stitching', 6]], 1, { warehouseId: undefined });
  await sell('Walk-in customer', [['Bed Sheet King Size', 1], ['Home delivery', 1]], 0);
  await sell('Karim & Sons Wholesale Cloth Merchants', [['Bath Towel Large', 15]], 0, { paymentType: 'credit' });

  const quote = (customer, lines, extra) =>
    call('POST', '/quotations', token, {
      ...(customers[customer] ? { customerId: customers[customer]._id } : { customerName: customer }),
      items: lines.map(([itemName, quantity, unitSellingPrice]) => ({ itemId: items[itemName]._id, quantity, unitSellingPrice })),
      ...extra,
    });
  await quote('Noor Hotel', [['Bed Sheet King Size', 30, 2450], ['Curtain stitching', 12, 650]], { validUntil: daysAgo(-14).slice(0, 10), discount: 1500 });
  await quote('Mrs. Tariq', [['Bath Towel Small', 6], ['Home delivery', 1]], { validUntil: daysAgo(1).slice(0, 10) });

  await call('POST', `/sales/${first._id}/payments`, token, { amount: 12000, note: 'Cash', paidAt: daysAgo(25) });
  await call('POST', `/customers/${customers['Bismillah Store']._id}/payments`, token, { amount: 10000, note: 'Old balance', paidAt: daysAgo(15) });
  await call('POST', '/receipts', token, {
    customerId: customers['Karim & Sons Wholesale Cloth Merchants']._id,
    amount: 135000,
    note: 'Bank transfer',
    paidAt: daysAgo(3),
  });

  const entry = (customer, body, days) => call('POST', '/entries', token, { customerId: customers[customer]._id, ...body, entryDate: daysAgo(days) });
  await entry('Bismillah Store', { type: 'debit', amount: 3000, description: 'Cash loan', withMoney: true }, 9);
  await entry('Bismillah Store', { type: 'credit', amount: 800, description: 'Two towels were damaged' }, 6);

  const supplierEntry = (body, days) => call('POST', '/supplier-entries', token, { vendorId: vendors['Al-Noor Mills']._id, ...body, entryDate: daysAgo(days) });
  await supplierEntry({ type: 'credit', amount: 2500, description: 'Truck fare they paid' }, 12);
  await supplierEntry({ type: 'debit', amount: 3600, description: 'Two bed sheets returned' }, 8);

  await call('POST', '/ledger', token, { type: 'debit', amount: 35000, category: 'Rent', description: 'Shop rent', entryDate: daysAgo(20) });
  await call('POST', '/ledger', token, { type: 'debit', amount: 4200, category: 'Electricity', description: 'Electricity bill', entryDate: daysAgo(10) });
  await call('POST', '/ledger', token, { type: 'debit', amount: 18000, category: 'Salary', description: 'Salary of the shop helper', entryDate: daysAgo(14) });
  await call('POST', '/ledger', token, { type: 'debit', amount: 1600, category: 'Transport', description: 'Delivery to Noor Hotel', entryDate: daysAgo(1) });
  await call('POST', '/ledger', token, { type: 'debit', amount: 20000, category: 'Owner took money', description: 'For the house', entryDate: daysAgo(4) });

  console.log('Demo data created.');
}

try {
  await seed();
  console.log(`\nOrganization code: ${ORG_CODE}\nPassword for every login: ${PASSWORD}`);
  console.log('admin@demo.test   manager@demo.test   staff@demo.test');
  console.log(`Super admin: ${process.env.SUPERADMIN_EMAIL}`);
} catch (error) {
  console.error('Seeding failed:', error.message);
  process.exitCode = 1;
} finally {
  server.close();
  await mongoose.disconnect();
}
