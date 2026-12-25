import mongoose from 'mongoose';

/**
 * Runs `work(session)` so that either every write happens or none do.
 * `work` can run more than once when two requests touch the same record,
 * so it must load what it changes itself.
 */
export async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(() => work(session));
  } finally {
    await session.endSession();
  }
}
