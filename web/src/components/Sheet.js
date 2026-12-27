import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useSave } from '../data';
import { ErrorNote } from './Feedback';
import { Field, TextInput } from './Form';
import { Icon } from './Icon';

const depthOf = (state) => state?.sheetDepth || 0;

// Each open sheet has a history entry. Sheets that close together are taken off the
// history in one step, because the browser only moves back after the current code ends.
let lowestClosed = Infinity;
function leaveHistory(depth) {
  if (lowestClosed === Infinity) {
    queueMicrotask(() => {
      const steps = depthOf(window.history.state) - lowestClosed + 1;
      lowestClosed = Infinity;
      if (steps > 0) window.history.go(-steps);
    });
  }
  lowestClosed = Math.min(lowestClosed, depth);
}

/**
 * A panel that slides up on phones and is centred on wide screens. The phone's Back
 * button closes it instead of leaving the page.
 */
export function Sheet({ title, onClose, footer, tall, children }) {
  const dialog = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const element = dialog.current;
    element.showModal();

    const depth = depthOf(window.history.state) + 1;
    window.history.pushState({ ...window.history.state, sheetDepth: depth }, '');
    const onBack = () => {
      if (depthOf(window.history.state) < depth) close.current();
    };
    window.addEventListener('popstate', onBack);

    return () => {
      window.removeEventListener('popstate', onBack);
      leaveHistory(depth);
      element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`sheet${tall ? ' tall' : ''}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="sheet-panel">
        <header className="sheet-header">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-footer">{footer}</footer> : null}
      </div>
    </dialog>
  );
}

/** A sheet with a form and a Save button that stays visible. */
export function FormSheet({ title, onClose, onSubmit, busy, error, submitLabel = 'Save', danger, children }) {
  return (
    <Sheet title={title} onClose={onClose}>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {children}
        <ErrorNote message={error} />
        <button type="submit" className={`btn block ${danger ? 'danger' : 'primary'}`} disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
      </form>
    </Sheet>
  );
}

/** Asks why, then voids a record. The record is kept and left out of totals. */
export function VoidSheet({ title, path, send, effect, message, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const { busy, error, save } = useSave();

  const submit = async () => {
    const result = await save({ path, reason }, () => send(path, { reason }), message);
    if (!result) return;
    onClose();
    onDone?.();
  };

  return (
    <FormSheet title={title} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={title} danger>
      <p>{effect} The record is kept and marked as cancelled. This cannot be undone.</p>
      <Field label="Reason" hint="Optional">
        <TextInput value={reason} onChange={setReason} placeholder="e.g. Entered twice" />
      </Field>
    </FormSheet>
  );
}

/**
 * Deletes an item, customer, supplier or warehouse. `onDone` runs after the sheet has left the
 * browser history, so it can go back to the list or close the sheet underneath.
 */
export function DeleteSheet({ kind, record, onClose, onDone }) {
  const { api } = useAuth();
  const { busy, error, save } = useSave();
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const submit = async () => {
    const path = `/deleted/${kind}/${record._id}`;
    const result = await save({ path }, () => api.post(path), `${record.name} deleted`);
    // The phone's Back button may have closed the sheet while it was saving.
    if (!result || !isOpen.current) return;
    window.addEventListener('popstate', () => onDone(), { once: true });
    onClose();
  };

  return (
    <FormSheet title={`Delete ${kind}`} onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel={`Delete ${kind}`} danger>
      <p><strong>{record.name}</strong> leaves your lists. Old sales and history stay.</p>
      <p>You can bring it back from Menu → Deleted.</p>
    </FormSheet>
  );
}

/** Puts a deleted record back in the lists. */
export function BringBack({ kind, record, onDone }) {
  const { api } = useAuth();
  const { busy, error, save } = useSave();
  const submit = async () => {
    const path = `/deleted/${kind}/${record._id}/restore`;
    if (await save({ path }, () => api.post(path), `${record.name} is back in your lists`)) onDone?.();
  };
  return (
    <>
      <ErrorNote message={error} />
      <button type="button" className="btn primary block" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Bring back'}</button>
    </>
  );
}
