import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote, Loaded } from '../components/Feedback';
import { Field, MethodField, MoneyInput, PickerButton, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { List, Row } from '../components/List';
import { CustomerPicker } from '../components/Pickers';
import { useSave } from '../data';
import { formatDate, fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { formatMoney, money } from '../utils/format';

const keyOf = (due) => due.sale || due.entry || 'opening';
const nameOf = (due) => ({ opening: 'Old balance', entry: due.description }[due.kind] || `Sale of ${formatDate(due.date)}`);

/** Clears the oldest balance first, the same way the API does. */
function oldestFirst(amount, dues) {
  let left = money(amount);
  return Object.fromEntries(
    dues.map((due) => {
      const applied = money(Math.min(left, due.due));
      left = money(left - applied);
      return [keyOf(due), applied];
    })
  );
}

/** `held` is an advance the customer already has. */
function PaymentForm({ dues, total, held, customer, customerField }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const { busy, error, setError, save } = useSave();
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [paidAt, setPaidAt] = useState('');
  // Null means the automatic split. Otherwise, what was typed for each balance.
  const [typed, setTyped] = useState(null);

  const received = Number(amount || 0);
  const extra = money(Math.max(0, received - total));
  // With more than what is owed, everything is cleared and there is nothing to split.
  const custom = extra > 0 ? null : typed;
  const balanceAfter = money(total - held - received);
  const automatic = oldestFirst(received, dues);
  const appliedTo = (due) => (custom ? Number(custom[keyOf(due)] || 0) : automatic[keyOf(due)]);
  const unsplit = money(received - extra - dues.reduce((sum, due) => sum + appliedTo(due), 0));

  const problem = () => {
    if (!(received > 0)) return 'Enter the amount received';
    const over = dues.find((due) => appliedTo(due) > due.due);
    if (over) return `${nameOf(over)} only has ${formatMoney(over.due)} due`;
    if (unsplit > 0) return `${formatMoney(unsplit)} is not assigned to anything yet`;
    if (unsplit < 0) return `The split is ${formatMoney(-unsplit)} more than the amount received`;
    return '';
  };

  const owes = () => {
    if (held > 0) return `Has an advance of ${formatMoney(held)}`;
    return total > 0 ? `Owes ${formatMoney(total)}` : 'Owes nothing';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return undefined;
    const saved = await save(
      {
        customerId: customer._id,
        amount: received,
        method,
        note,
        ...(paidAt && { paidAt: fromDateTimeInput(paidAt) }),
        ...(custom && { allocations: dues.map((due) => ({ kind: due.kind, sale: due.sale, entry: due.entry, amount: appliedTo(due) })) }),
      },
      (body) => api.post('/receipts', body),
      ({ balanceAfter: left }) => {
        if (left > 0) return `Payment saved. ${formatMoney(left)} still due.`;
        return left < 0 ? `Payment saved. The advance is now ${formatMoney(-left)}.` : 'Payment saved. Nothing left to pay.';
      }
    );
    if (saved) navigate(`/org/customers/${customer._id}`, { replace: true });
    return undefined;
  };

  return (
    <Page
      title="Receive payment"
      back="/org/payments"
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total">
            <span>{balanceAfter < 0 ? 'Advance after' : 'Balance after'}</span>
            <strong>{formatMoney(Math.abs(balanceAfter))}</strong>
          </div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Save payment'}</button>
        </>
      }
    >
      <div className="form">
        {customerField}
        <Field label="Amount received" hint={owes()}>
          <MoneyInput className="input big" value={amount} onChange={(value) => { setAmount(value); setError(''); }} autoFocus />
        </Field>
        {extra > 0 ? (
          <p className="note">
            {total > 0 ? `This is ${formatMoney(extra)} more than owed. It` : `${customer.name} owes nothing. The money`} will be kept as an advance for the next sale.
          </p>
        ) : null}
        {total > 0 && received !== total ? (
          <button type="button" className="btn small" onClick={() => setAmount(String(total))}>Full amount, {formatMoney(total)}</button>
        ) : null}

        {dues.length > 0 ? (
          <List
            title={custom ? 'Your split' : 'Goes to the oldest first'}
            action={
              extra > 0 ? null : (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setTyped(custom ? null : Object.fromEntries(dues.map((due) => [keyOf(due), automatic[keyOf(due)] ? String(automatic[keyOf(due)]) : ''])))}
                >
                  {custom ? 'Use oldest first' : 'Change split'}
                </button>
              )
            }
          >
            {dues.map((due) => {
              const applied = appliedTo(due);
              const left = money(due.due - applied);
              if (custom) {
                return (
                  <div className="row-block" key={keyOf(due)}>
                    <Field label={nameOf(due)} hint={`${formatMoney(due.due)} due`}>
                      <MoneyInput value={custom[keyOf(due)]} onChange={(value) => setTyped({ ...custom, [keyOf(due)]: value })} />
                    </Field>
                  </div>
                );
              }
              return (
                <Row
                  key={keyOf(due)}
                  title={nameOf(due)}
                  sub={`${formatMoney(due.due)} due`}
                  end={applied > 0 ? formatMoney(applied) : '–'}
                  endSub={applied > 0 && (left > 0 ? `${formatMoney(left)} left` : <span className="good-text">Cleared</span>)}
                />
              );
            })}
          </List>
        ) : null}

        <MethodField value={method} onChange={setMethod} />
        <Field label="Note" hint="Optional"><TextInput value={note} onChange={setNote} placeholder="e.g. Cheque number" /></Field>
        {paidAt ? (
          <Field label="Date received">
            <input className="input" type="datetime-local" value={paidAt} max={toDateTimeInput(new Date())} onChange={(event) => setPaidAt(event.target.value)} />
          </Field>
        ) : (
          <button type="button" className="link-btn" onClick={() => setPaidAt(toDateTimeInput(new Date()))}>Received on another day?</button>
        )}
      </div>
    </Page>
  );
}

export default function ReceivePayment() {
  const { api } = useAuth();
  const [params] = useSearchParams();
  const [customerId, setCustomerId] = useState(params.get('customer'));
  const [choosing, setChoosing] = useState(false);
  const query = useQuery({
    queryKey: ['dues', customerId],
    queryFn: () => api.post('/receipts/preview', { customerId }),
    enabled: Boolean(customerId),
  });

  const customerField = (
    <Field label="Customer">
      <PickerButton value={query.data?.customer.name} placeholder="Choose who paid" onClick={() => setChoosing(true)} />
    </Field>
  );
  const picker = choosing ? (
    <CustomerPicker
      owing
      onPick={(customer) => setCustomerId(customer.customerId)}
      onClose={() => setChoosing(false)}
    />
  ) : null;

  if (query.data) {
    const { split, total, heldAdvance, customer } = query.data;
    return (
      <>
        <PaymentForm key={customerId} dues={split} total={total} held={heldAdvance} customer={customer} customerField={customerField} />
        {picker}
      </>
    );
  }
  return (
    <Page title="Receive payment" back="/org/payments">
      <div className="form">
        {customerId ? <Loaded query={query}>{() => null}</Loaded> : customerField}
      </div>
      {picker}
    </Page>
  );
}
