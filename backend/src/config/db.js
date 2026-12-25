import mongoose from 'mongoose';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', 'mongo']);

/** Host list and database name of a MongoDB URI, without the credentials. */
export function describeDatabase(uri) {
  const match = /^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)(?:\/([^?]*))?/i.exec(String(uri || ''));
  const hosts = (match?.[1] || '').split(',').map((host) => host.replace(/:\d+$/, ''));
  return { hosts, name: match?.[2] || '' };
}

export function isLocalDatabase(uri) {
  const { hosts } = describeDatabase(uri);
  return hosts.length > 0 && hosts.every((host) => LOCAL_HOSTS.has(host));
}

/** Stops a development machine from connecting to the production database by accident. */
export function assertSafeDatabase(uri) {
  const isDeployed = process.env.NODE_ENV === 'production' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (isDeployed) return;

  const { name } = describeDatabase(uri);
  if (/_prod$/i.test(name) && !isLocalDatabase(uri)) {
    throw new Error(
      `Refusing to connect to the production database "${name}" from a development machine. Use "npm run dev:local".`
    );
  }
}

export async function connectDB(uri) {
  assertSafeDatabase(uri);
  await mongoose.connect(uri);
}
