// Makes the database delete activity log entries 90 days after they were written.
//
//   node --env-file=<env file> scripts/expire-activity-logs.js [--remote]           report only
//   node --env-file=<env file> scripts/expire-activity-logs.js [--remote] --apply   switch it on
//
// Entries that are already older go within minutes of switching it on, and only a backup
// still has them. No other collection is affected.
//
// Run scrub-activity-passwords.js first: it reads the old entries to list the users who
// must choose a new password. This is a script and not an index in the model, because the
// API creates the model's indexes by itself, and a deploy must not delete anything.
import mongoose from 'mongoose';
import { connectForScript } from './lib/connect.js';

const DAYS = 90;
const SECONDS = DAYS * 24 * 60 * 60;
const INDEX = 'expire_after_90_days';

const db = await connectForScript();
const logs = db.collection('activitylogs');

const old = { createdAt: { $lt: new Date(Date.now() - SECONDS * 1000) } };
const [total, expired, oldest] = await Promise.all([
  logs.countDocuments(),
  logs.countDocuments(old),
  logs.findOne({ createdAt: { $type: 'date' } }, { sort: { createdAt: 1 }, projection: { createdAt: 1 } }),
]);
const isOn = (await logs.indexes().catch(() => [])).some((index) => index.name === INDEX);

console.log(`${total} activity entries. Oldest: ${oldest?.createdAt.toISOString().slice(0, 10) || 'none'}.`);
console.log(`${expired} of them are older than ${DAYS} days.`);

if (isOn) {
  console.log('The expiry is already on. Nothing changed.');
} else if (process.argv.includes('--apply')) {
  await logs.createIndex({ createdAt: 1 }, { name: INDEX, expireAfterSeconds: SECONDS });
  console.log(`The expiry is on. The ${expired} old entries will be deleted within minutes.`);
} else {
  console.log(`Nothing changed. Run again with --apply to delete those ${expired} and switch the expiry on.`);
}

await mongoose.disconnect();
