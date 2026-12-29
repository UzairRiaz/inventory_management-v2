import React, { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { formatDateTime } from '../utils/dates';
import { formatMoney, methodName } from '../utils/format';
import { Facts } from './List';
import { Sheet, VoidSheet } from './Sheet';

/**
 * Details of a debit or credit on an account, with Cancel for managers. `due` is what is still
 * unpaid of it, and `effect` says what cancelling does.
 */
export function EntrySheet({ entry, path, moneyLabel, effect, onClose }) {
  const { api, canManage } = useAuth();
  const [voiding, setVoiding] = useState(false);
  const { type, amount, description, due, method, date, addedBy } = entry;
  return (
    <Sheet title={type === 'debit' ? 'Debit' : 'Credit'} onClose={onClose}>
      <Facts
        items={[
          ['Amount', formatMoney(amount)],
          ['For', description],
          ['Still due', due > 0 && due < amount && formatMoney(due)],
          [moneyLabel, method && methodName(method)],
          ['Date', formatDateTime(date)],
          ['Added by', addedBy],
        ]}
      />
      {canManage ? <button type="button" className="btn danger-text" onClick={() => setVoiding(true)}>Cancel entry</button> : null}
      {voiding ? (
        <VoidSheet
          title="Cancel entry"
          path={path}
          send={api.post}
          effect={`${effect}${method ? ' The money also leaves the cash book.' : ''}`}
          message="Entry cancelled"
          onClose={() => setVoiding(false)}
          onDone={onClose}
        />
      ) : null}
    </Sheet>
  );
}
