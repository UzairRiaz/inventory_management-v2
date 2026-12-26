import mongoose from 'mongoose';
import { describeDatabase, isLocalDatabase } from '../../src/config/db.js';

/** Connects a maintenance script. Remote databases need an explicit --remote flag. */
export async function connectForScript() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  const { hosts, name } = describeDatabase(uri);
  if (!isLocalDatabase(uri) && !process.argv.includes('--remote')) {
    throw new Error(`"${name}" on ${hosts.join(', ')} is not a local database. Add --remote if you mean it.`);
  }

  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  console.error(`Connected to "${name}" on ${hosts.join(', ')}`);
  return mongoose.connection.db;
}
