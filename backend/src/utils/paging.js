import { badRequest } from './errors.js';

/** Reads ?limit= and ?page=. Returns null when no limit was asked for. */
export function readPaging({ limit, page } = {}) {
  if (limit === undefined) return null;
  const size = Number(limit);
  const number = Number(page || 1);
  if (!Number.isInteger(size) || size < 1 || !Number.isInteger(number) || number < 1) throw badRequest('Invalid page');
  return { limit: Math.min(size, 100), skip: (number - 1) * Math.min(size, 100), page: number };
}

/**
 * Sends one page as { items, page, hasMore }. Without ?limit= the full list is sent as a
 * plain array, which is what earlier versions of the web app expect.
 */
export async function sendList(req, res, query) {
  const paging = readPaging(req.query);
  if (!paging) return res.json(await query);

  const rows = await query.skip(paging.skip).limit(paging.limit + 1);
  return res.json({ items: rows.slice(0, paging.limit), page: paging.page, hasMore: rows.length > paging.limit });
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A case-insensitive "contains" filter that treats the search text literally. */
export function containsText(text) {
  const value = String(text || '').trim();
  return value ? { $regex: escapeRegex(value), $options: 'i' } : null;
}

/** Matches the whole text, ignoring case. */
export const exactText = (text) => ({ $regex: `^${escapeRegex(String(text).trim())}$`, $options: 'i' });
