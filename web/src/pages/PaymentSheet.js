import React, { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Facts } from '../components/List';
import { Sheet, VoidSheet } from '../components/Sheet';
import { formatDateTime } from '../utils/dates';
import { formatMoney, methodName } from '../utils/format';

const PART_NAMES = { opening: 'Old balance', entry: 'Debit entry', advance: 'Kept as advance' };

function voidPath({ receipt, sale, customer, id }) {
  if (receipt) return `/receipts/${receipt}/void`;
  return sale ? `/sales/${sale}/payments/${id}/void` : `/customers/${customer}/payments/${id}/void`;
}

/**
 * Details of a payment, with Cancel for managers. `payment` has id, amount, date and either
 * receipt, sale or customer. `fixed` payments belong to a sale paid in full, and
 * `fromAdvance` ones came from money the customer paid earlier.
 */
export default function PaymentSheet({ payment, onClose }) {
  const { api, canManage } = useAuth();
  const [voiding, setVoiding] = useState(false);
  const parts = payment.parts || [];
  const canCancel = canManage && !payment.fixed && !payment.fromAdvance;

  return (
    <Sheet title={payment.fromAdvance ? 'Paid from advance' : 'Payment'} onClose={onClose}>
      <Facts
        items={[
          ['Amount', formatMoney(payment.amount)],
          ['Customer', payment.customerName],
          ['Paid with', methodName(payment.method)],
          ['Date', formatDateTime(payment.date)],
          ['Received by', payment.receivedBy],
          ['Note', !payment.fromAdvance && payment.note],
          ...(parts.length > 1 || parts[0]?.kind === 'advance'
            ? parts.map((part, index) => [PART_NAMES[part.kind] || `Sale ${index + 1}`, formatMoney(part.amount)])
            : []),
        ]}
      />
      {payment.fromAdvance ? <p className="hint">This came from money they paid earlier, or from a credit entry. To give it back to their advance, cancel the sale.</p> : null}
      {payment.fixed && !payment.fromAdvance && canManage ? <p className="hint">This was paid with the sale. To change it, edit the sale.</p> : null}
      {canCancel ? (
        <button type="button" className="btn danger-text" onClick={() => setVoiding(true)}>Cancel payment</button>
      ) : null}
      {voiding ? (
        <VoidSheet
          title="Cancel payment"
          path={voidPath(payment)}
          send={api.post}
          effect={
            payment.receipt
              ? 'The whole payment is taken back, including any part that went to other sales or entries, and the customer owes it again.'
              : 'The customer owes this amount again.'
          }
          message="Payment cancelled"
          onClose={() => setVoiding(false)}
          onDone={onClose}
        />
      ) : null}
    </Sheet>
  );
}
