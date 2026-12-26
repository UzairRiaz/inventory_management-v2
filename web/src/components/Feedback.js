import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

// ── Messages after an action ──────────────────────────────

const ToastContext = createContext(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }) {
  const [message, setMessage] = useState('');
  const timer = useRef();

  const show = useCallback((text) => {
    clearTimeout(timer.current);
    setMessage(text);
    timer.current = setTimeout(() => setMessage(''), 3500);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toast-area" role="status">
        {message ? <div className="toast"><Icon name="check" size={18} />{message}</div> : null}
      </div>
    </ToastContext.Provider>
  );
}

// ── Loading, errors and empty lists ───────────────────────

export function ErrorNote({ message, onRetry }) {
  if (!message) return null;
  return (
    <div className="error-note" role="alert">
      <span>{message}</span>
      {onRetry ? <button type="button" className="btn small" onClick={onRetry}>Try again</button> : null}
    </div>
  );
}

export function Empty({ title, children, action }) {
  return (
    <div className="empty">
      <div className="empty-title">{title}</div>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

export function Skeleton({ rows = 5 }) {
  return (
    <div className="list" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="row skeleton-row">
          <div><i style={{ width: '55%' }} /><i style={{ width: '35%' }} /></div>
          <i style={{ width: 64 }} />
        </div>
      ))}
    </div>
  );
}

/** Shows a query's skeleton or error, and its content once there is something to show. */
export function Loaded({ query, rows, children }) {
  if (query.data !== undefined) {
    return (
      <>
        {query.isError ? <ErrorNote message={`This may be out of date. ${query.error.message}`} onRetry={query.refetch} /> : null}
        {children(query.data)}
      </>
    );
  }
  if (query.isError) return <ErrorNote message={query.error.message} onRetry={query.refetch} />;
  return <Skeleton rows={rows} />;
}

/** Loads the next page when it scrolls into view. The button also works on its own. */
export function LoadMore({ query }) {
  const ref = useRef(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  useEffect(() => {
    if (!hasNextPage || !ref.current || !window.IntersectionObserver) return undefined;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && fetchNextPage(), { rootMargin: '400px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [hasNextPage, fetchNextPage]);

  if (!hasNextPage) return null;
  return (
    <button ref={ref} type="button" className="btn block" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>
      {isFetchingNextPage ? 'Loading…' : 'Show more'}
    </button>
  );
}

// ── Banners above the page ────────────────────────────────

export function OfflineBanner() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  if (online) return null;
  return <div className="banner warning" role="status">You are offline. Nothing can be saved until you are connected again.</div>;
}

/** Offers a new version once it has downloaded. */
export function UpdateBanner() {
  const [registration, setRegistration] = useState(null);
  useEffect(() => {
    const onReady = (event) => setRegistration(event.detail);
    window.addEventListener('app-update-ready', onReady);
    return () => window.removeEventListener('app-update-ready', onReady);
  }, []);
  if (!registration) return null;

  const update = () => {
    const worker = registration.waiting;
    if (!worker) {
      window.location.reload();
      return;
    }
    worker.addEventListener('statechange', (event) => {
      if (event.target.state === 'activated') window.location.reload();
    });
    worker.postMessage({ type: 'SKIP_WAITING' });
  };

  return (
    <div className="banner" role="status">
      <span>A new version is ready.</span>
      <button type="button" className="btn small" onClick={update}>Update</button>
    </div>
  );
}
