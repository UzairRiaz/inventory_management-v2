import { useCallback, useRef, useState } from 'react';

function newRequestId() {
  // crypto.randomUUID is missing on plain http pages, such as a local preview on a phone.
  const bytes = window.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Saves a form once per press. While a save is running further presses are ignored,
 * and retrying the same content after a lost connection reuses its request id, so the
 * server returns the first record instead of creating a second one.
 */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const last = useRef({ content: null, id: null });

  const submit = useCallback(async (payload, send) => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);

    const content = JSON.stringify(payload);
    if (last.current.content !== content) last.current = { content, id: newRequestId() };

    try {
      const result = await send({ ...payload, clientRequestId: last.current.id });
      last.current = { content: null, id: null };
      return result;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);

  return { busy, submit };
}
