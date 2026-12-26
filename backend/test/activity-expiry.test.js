import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';

const script = fileURLToPath(new URL('../scripts/expire-activity-logs.js', import.meta.url));
const daysAgo = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
let server;
let db;

before(async () => {
  // The database looks for expired entries every second instead of every minute.
  server = await MongoMemoryServer.create({ instance: { args: ['--setParameter', 'ttlMonitorSleepSecs=1'] } });
  await mongoose.connect(server.getUri('expiry_test'));
  db = mongoose.connection.db;
});
after(async () => {
  await mongoose.disconnect();
  await server?.stop();
});

const run = async (...args) => {
  const env = { ...process.env, MONGODB_URI: server.getUri('expiry_test') };
  return (await promisify(execFile)(process.execPath, [script, ...args], { env })).stdout;
};
const names = async () => (await db.collection('activitylogs').find().sort({ createdAt: 1 }).toArray()).map((log) => log.name);

test('activity older than 90 days is deleted, and nothing else', async () => {
  await db.collection('activitylogs').insertMany([
    { name: 'old', createdAt: daysAgo(91) },
    { name: 'recent', createdAt: daysAgo(89) },
    { name: 'today', createdAt: new Date() },
  ]);
  await db.collection('sales').insertOne({ createdAt: daysAgo(400) });

  assert.match(await run(), /1 of them are older than 90 days/);
  assert.equal((await db.collection('activitylogs').indexes()).length, 1);
  assert.deepEqual(await names(), ['old', 'recent', 'today']);

  await run('--apply');
  for (let tries = 0; tries < 60 && (await names()).length > 2; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.deepEqual(await names(), ['recent', 'today']);
  assert.equal(await db.collection('sales').countDocuments(), 1);

  assert.match(await run('--apply'), /already on/);
  assert.equal((await db.collection('activitylogs').indexes()).length, 2);
});
