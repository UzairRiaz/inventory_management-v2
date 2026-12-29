import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote } from '../components/Feedback';
import { Choice, Field, MethodField, MoneyInput, PickerButton, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { CustomerPicker } from '../components/Pickers';
import { useGet, useSave } from '../data';
import { fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { formatMoney, money } from '../utils/format';

const TYPES = [
  { value: 'debit', label: 'Debit, owes more' },
  { value: 'credit', label: 'Credit, owes less' },
];
const MONEY_GIVEN = [
  { value: 'no', label: 'No money given' },
  { value: 'yes', label: 'Gave them money' },
];

/** Changes what a customer owes without a sale or a payment. */
export default function EntryForm() {
  const { api } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { busy, error, save } = useSave();
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const balances = useGet('/customers/balances');
  const [customerId, setCustomerId] = useState(params.get('customer'));
  const [choosing, setChoosing] = useState(false);
  const [type, setType] = useState('debit');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [given, setGiven] = useState('no');
  const [method, setMethod] = useState('cash');
  const [entryDate, setEntryDate] = useState('');

  const customer = balances.data?.find((row) => row.customerId === customerId);
  const isDebit = type === 'debit';
  const moneyGiven = isDebit && given === 'yes';
  const balance = customer?.total || 0;
  const after = money(balance + (isDebit ? 1 : -1) * Number(amount || 0));
  const say = (total) => {
    if (total === 0) return 'Owes nothing';
    return total > 0 ? `Owes ${formatMoney(total)}` : `Has an advance of ${formatMoney(-total)}`;
  };

  const problem = () => {
    if (!customerId) return 'Choose the customer';
    if (!(Number(amount) > 0)) return 'Enter the amount';
    return description.trim() ? '' : 'Say what this is for';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return;
    const saved = await save(
      {
        customerId,
        type,
        amount: Number(amount),
        description: description.trim(),
        ...(moneyGiven && { moneyGiven, method }),
        ...(entryDate && { entryDate: fromDateTimeInput(entryDate) }),
      },
      (body) => api.post('/entries', body),
      'Entry saved'
    );
    if (saved) navigate(`/org/customers/${customerId}`, { replace: true });
  };

  return (
    <Page
      title="Debit or credit entry"
      back={customerId ? `/org/customers/${customerId}` : '/org/customers'}
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total">
            <span>{after < 0 ? 'Advance after' : 'Balance after'}</span>
            <strong>{customer ? formatMoney(Math.abs(after)) : '–'}</strong>
          </div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Save entry'}</button>
        </>
      }
    >
      <div className="form">
        <Field label="Customer">
          <PickerButton value={customer?.name} detail={customer && say(balance)} placeholder="Choose customer" onClick={() => setChoosing(true)} />
        </Field>
        <Choice label="Kind of entry" value={type} onChange={setType} options={TYPES} />
        <Field label="Amount"><MoneyInput className="input big" value={amount} onChange={setAmount} /></Field>
        <Field label="What for" hint="Shown on their statement">
          <TextInput value={description} onChange={setDescription} maxLength={200} placeholder={isDebit ? 'e.g. Cash loan, carriage' : 'e.g. Damaged goods, balance forgiven'} />
        </Field>
        {isDebit ? <Choice label="Did you give them money?" value={given} onChange={setGiven} options={MONEY_GIVEN} /> : null}
        {moneyGiven ? (
          <>
            <MethodField value={method} onChange={setMethod} />
            <p className="hint">This is also saved as money out in the cash book.</p>
          </>
        ) : null}
        {isDebit ? null : (
          <p className="hint">
            Did they pay you? Use <Link className="link-btn" to={`/org/payments/new${customerId ? `?customer=${customerId}` : ''}`} replace>Receive payment</Link> instead, so the money is in the cash book.
          </p>
        )}
        {entryDate ? (
          <Field label="Date">
            <input className="input" type="datetime-local" value={entryDate} max={toDateTimeInput(new Date())} onChange={(event) => setEntryDate(event.target.value)} />
          </Field>
        ) : (
          <button type="button" className="link-btn" onClick={() => setEntryDate(toDateTimeInput(new Date()))}>On another day?</button>
        )}
      </div>
      {choosing ? <CustomerPicker onPick={(row) => setCustomerId(row.customerId)} onClose={() => setChoosing(false)} /> : null}
    </Page>
  );
}
