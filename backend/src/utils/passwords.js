import bcrypt from 'bcryptjs';
import { badRequest, HttpError } from './errors.js';

const MAX_ATTEMPTS = 8;
const LOCK_MINUTES = 15;
const MIN_LENGTH = 8;

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) {
    throw badRequest(`Password must be at least ${MIN_LENGTH} characters`);
  }
  return bcrypt.hash(password, 10);
}

/** Checks a login and locks the account for a while after repeated failures. */
export async function verifyLogin(user, password) {
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw new HttpError(429, 'Too many failed attempts. Please try again in 15 minutes.');
  }

  const account = { _id: user._id };
  if (await bcrypt.compare(String(password), user.passwordHash || '')) {
    if (user.failedLogins) {
      await user.constructor.updateOne(account, { $set: { failedLogins: 0 }, $unset: { lockedUntil: 1 } });
    }
    return true;
  }

  const updated = await user.constructor.findOneAndUpdate(account, { $inc: { failedLogins: 1 } }, { new: true });
  if (updated && updated.failedLogins >= MAX_ATTEMPTS) {
    await user.constructor.updateOne(account, {
      $set: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60 * 1000) },
    });
  }
  return false;
}
