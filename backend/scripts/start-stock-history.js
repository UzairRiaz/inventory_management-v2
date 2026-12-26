// Gives every stock quantity a starting line in the stock history.
//
//   node --env-file=<env file> scripts/start-stock-history.js [--remote] [--apply]
//
// Dry run by default. Only adds history lines; quantities are never changed. The line
// covers what the history does not explain yet, so it is safe to run after people have
// started using the new version, and running it again changes nothing.
import mongoose from 'mongoose';
import { connectForScript } from './lib/connect.js';

const apply = process.argv.includes('--apply');
const db = await connectForScript();
const movements = db.collection('stockmovements');

async function startHistory(stockId, session) {
  const stock = await db.collection('stocks').findOne({ _id: stockId }, { session });
  const key = { organization: stock.organization, warehouse: stock.warehouse, item: stock.item };
  const history = await movements.find(key, { session }).sort({ createdAt: 1 }).toArray();

  const explained = history.reduce((sum, movement) => sum + movement.delta, 0);
  const missing = Math.round((stock.quantity - explained) * 1000) / 1000;
  if (missing === 0) return 'complete';
  if (history.some((movement) => movement.reason === 'opening')) return 'mismatch';

  if (apply) {
    const createdAt = history.length > 0 ? new Date(history[0].createdAt.getTime() - 1) : new Date();
    await movements.insertOne(
      { ...key, delta: missing, balance: missing, reason: 'opening', note: 'Quantity when history started', createdAt },
      { session }
    );
  }
  return 'added';
}

const counts = { added: 0, complete: 0, mismatch: 0 };
for (const { _id } of await db.collection('stocks').find().project({ _id: 1 }).toArray()) {
  const session = await mongoose.startSession();
  try {
    const result = await session.withTransaction(() => startHistory(_id, session));
    counts[result] += 1;
    if (result === 'mismatch') console.error(`Stock ${_id} does not match its history. It was left alone.`);
  } finally {
    await session.endSession();
  }
}

console.log(JSON.stringify(counts));
console.error(apply ? `Added ${counts.added} starting line(s).` : `Dry run: ${counts.added} line(s) would be added.`);
if (counts.mismatch > 0) process.exitCode = 1;
await mongoose.disconnect();
