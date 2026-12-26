import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType, useSearchParams } from 'react-router-dom';

/** Keeps a filter in the address, so going back to a list keeps it as it was. */
export function useUrlState(key, fallback = '') {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? fallback;
  const setValue = useCallback(
    (next) =>
      setParams(
        (current) => {
          const updated = new URLSearchParams(current);
          if (next === fallback) updated.delete(key);
          else updated.set(key, next);
          return updated;
        },
        { replace: true }
      ),
    [setParams, key, fallback]
  );
  return [value, setValue];
}

/** The value once typing has paused, so a search does not run on every key. */
export function useSettled(value, delay = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

const scrollPositions = new Map();

/** New pages start at the top. Going back returns to where the list was. */
export function useScrollMemory() {
  const { key, pathname } = useLocation();
  const type = useNavigationType();
  const arrival = useRef();
  arrival.current = { key, type };

  // Runs when the page changes, but not when only a filter in the address does.
  useLayoutEffect(() => {
    window.history.scrollRestoration = 'manual';
    window.scrollTo(0, arrival.current.type === 'POP' ? scrollPositions.get(arrival.current.key) || 0 : 0);
  }, [pathname]);

  useEffect(() => {
    const remember = () => scrollPositions.set(key, window.scrollY);
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, [key]);
}

/** Tells the styles how much of the screen the keyboard covers, so Save stays above it. */
export function useKeyboardInset() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return undefined;
    const update = () => {
      const covered = window.innerHeight - viewport.height - viewport.offsetTop;
      const inset = viewport.scale === 1 && covered > 80 ? covered : 0;
      document.documentElement.style.setProperty('--keyboard', `${inset}px`);
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
}

const readStored = (key) => {
  try {
    return window.localStorage.getItem(key) || '';
  } catch (_error) {
    return '';
  }
};

/** A small choice remembered on this device, such as the usual warehouse. */
export function useRemembered(key) {
  const [value, setValue] = useState(() => readStored(key));
  const remember = useCallback(
    (next) => {
      setValue(next);
      try {
        window.localStorage.setItem(key, next);
      } catch (_error) {
        // Private browsing: it is only a convenience.
      }
    },
    [key]
  );
  return [value, remember];
}
