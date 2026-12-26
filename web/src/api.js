const API_BASE_URL = process.env.REACT_APP_API_URL || 'http://localhost:5000';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request(method, path, body, { token, onSessionEnded } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (_error) {
    throw new ApiError('Could not reach the server. Check your internet connection and try again.');
  }

  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 401 && token) onSessionEnded?.();
  throw new ApiError(data.message || 'Something went wrong. Please try again.', response.status);
}

/** The API for one login. */
export function createApi(token, onSessionEnded) {
  const session = { token, onSessionEnded };
  return {
    get: (path) => request('GET', path, undefined, session),
    post: (path, body = {}) => request('POST', path, body, session),
    put: (path, body) => request('PUT', path, body, session),
  };
}

export const login = {
  organization: (payload) => request('POST', '/auth/organization/login', payload),
  superadmin: (payload) => request('POST', '/auth/superadmin/login', payload),
};

/** Adds query parameters, leaving out empty ones. */
export function withParams(path, params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, value);
  }
  const query = search.toString();
  if (!query) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${query}`;
}
