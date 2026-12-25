// Removes plain-text passwords that older versions wrote into the activity log.
// Only the password fields are removed; the rest of each entry stays.
//
//   node --env-file=<env file> scripts/scrub-activity-passwords.js [--remote]           count only
//   node --env-file=<env file> scripts/scrub-activity-passwords.js [--remote] --apply   remove them
import mongoose from 'mongoose';
import { connectForScript } from './lib/connect.js';

const FIELDS = ['password', 'adminPassword', 'currentPassword', 'newPassword'].map((key) => `details.requestData.${key}`);

const db = await connectForScript();
const logs = db.collection('activitylogs');
const filter = { $or: FIELDS.map((field) => ({ [field]: { $exists: true } })) };

const affected = await logs.find(filter).project({ 'details.userEmail': 1 }).toArray();
const emails = [...new Set(affected.map((log) => log.details?.userEmail).filter(Boolean))].sort();
console.log(`${affected.length} activity entries contain a password.`);
if (emails.length) console.log(`These users should choose a new password:\n  ${emails.join('\n  ')}`);

if (process.argv.includes('--apply')) {
  const result = await logs.updateMany(filter, { $unset: Object.fromEntries(FIELDS.map((field) => [field, ''])) });
  console.log(`Cleaned ${result.modifiedCount} entries.`);
} else if (affected.length) {
  console.log('Nothing changed. Run again with --apply to remove them.');
}

await mongoose.disconnect();
