import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { withParams } from '../api';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote } from '../components/Feedback';
import { Choice, Field, MethodField, MoneyInput, PickerButton, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { CustomerPicker } from '../components/Pickers';
import { useGet, useSave } from '../data';
import { fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { formatMoney, money } from '../utils/format';
import { SupplierPicker } from './Suppliers';

const PARTY_CHOICES = [
  { value: 'customer', label: 'Customer' },
  { value: 'supplier', label: 'Supplier' },
];

/**
 * What differs between the two accounts. `raises` is the kind that makes the balance grow: a
 * customer owes more after a debit, and we owe a supplier more after a credit. `money` has the
 * choices for each kind that can also be money changing hands.
 */
const PARTIES = {
  customer: {
    label: 'Customer',
    balances: '/customers/balances',
    save: '/entries',
    idField: 'customerId',
    Picker: CustomerPicker,
    balanceOf: (row) => row.total,
    accountOf: (row) => `/org/customers/${row.customerId}`,
    list: '/org/customers',
    raises: 'debit',
    types: [{ value: 'debit', label: 'Debit, owes more' }, { value: 'credit', label: 'Credit, owes less' }],
    examples: { debit: 'e.g. Cash loan, carriage', credit: 'e.g. Damaged goods, balance forgiven' },
    money: { debit: ['No money given', 'Gave them money', 'money out'] },
    owes: 'Owes',
    advance: 'Has an advance of',
  },
  supplier: {
    label: 'Supplier',
    balances: '/purchases/suppliers',
    save: '/supplier-entries',
    idField: 'vendorId',
    Picker: SupplierPicker,
    balanceOf: (row) => row.owed,
    accountOf: (row) => withParams('/org/suppliers/account', { id: row.vendorId, name: row.name }),
    list: '/org/suppliers',
    raises: 'credit',
    types: [{ value: 'credit', label: 'Credit, you owe more' }, { value: 'debit', label: 'Debit, you owe less' }],
    examples: { credit: 'e.g. Truck fare they paid', debit: 'e.g. Goods returned, discount' },
    money: { credit: ['No money received', 'They gave you money', 'money in'], debit: ['No money paid', 'You paid them', 'money out'] },
    owes: 'You owe',
    advance: 'You have an advance of',
  },
};

/**
 * Changes what a customer owes, or what we owe a supplier, without a sale or a purchase. With
 * `paying` it is a payment to a supplier, which is a debit with money.
 */
function EntryEditor({ party, startId, paying, partyChoice }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const { busy, error, save } = useSave();
  const { label, idField, Picker, ...config } = PARTIES[party];
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const balances = useGet(config.balances);
  const [id, setId] = useState(startId);
  const [choosing, setChoosing] = useState(false);
  const [type, setType] = useState(paying ? 'debit' : config.raises);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [moved, setMoved] = useState(paying ? 'yes' : 'no');
  const [method, setMethod] = useState('cash');
  const [entryDate, setEntryDate] = useState('');

  // Names that were never saved have no id, so nothing chosen must not match them.
  const chosen = id ? balances.data?.find((row) => row[idField] === id) : undefined;
  const moneyWords = config.money[type];
  const withMoney = Boolean(moneyWords) && moved === 'yes';
  // The API calls it "Payment" when nothing is typed.
  const needsDescription = !(party === 'supplier' && type === 'debit' && withMoney);
  const balance = chosen ? config.balanceOf(chosen) : 0;
  const after = money(balance + (type === config.raises ? 1 : -1) * Number(amount || 0));
  const say = () => {
    if (balance === 0) return `${config.owes} nothing`;
    return balance > 0 ? `${config.owes} ${formatMoney(balance)}` : `${config.advance} ${formatMoney(-balance)}`;
  };

  const problem = () => {
    if (!id) return `Choose the ${party}`;
    if (!(Number(amount) > 0)) return 'Enter the amount';
    return needsDescription && !description.trim() ? 'Say what this is for' : '';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return;
    const saved = await save(
      {
        [idField]: id,
        type,
        amount: Number(amount),
        description: description.trim(),
        ...(withMoney && { withMoney, method }),
        ...(entryDate && { entryDate: fromDateTimeInput(entryDate) }),
      },
      (body) => api.post(config.save, body),
      paying ? 'Payment saved' : 'Entry saved'
    );
    if (saved) navigate(chosen ? config.accountOf(chosen) : config.list, { replace: true });
  };

  return (
    <Page
      title={paying ? 'Pay supplier' : 'Debit or credit entry'}
      back={chosen ? config.accountOf(chosen) : config.list}
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total">
            <span>{after < 0 ? 'Advance after' : 'Balance after'}</span>
            <strong>{chosen ? formatMoney(Math.abs(after)) : '–'}</strong>
          </div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>
            {busy ? 'Saving…' : `Save ${paying ? 'payment' : 'entry'}`}
          </button>
        </>
      }
    >
      <div className="form">
        {partyChoice}
        <Field label={label}>
          <PickerButton value={chosen?.name} detail={chosen && say()} placeholder={`Choose ${party}`} onClick={() => setChoosing(true)} />
        </Field>
        {paying ? null : <Choice label="Kind of entry" value={type} onChange={setType} options={config.types} />}
        <Field label={paying ? 'Amount paid' : 'Amount'}><MoneyInput className="input big" value={amount} onChange={setAmount} /></Field>
        {paying && balance > 0 && Number(amount) !== balance ? (
          <button type="button" className="btn small" onClick={() => setAmount(String(balance))}>Full amount, {formatMoney(balance)}</button>
        ) : null}
        <Field label={paying ? 'Note' : 'What for'} hint={(needsDescription ? party === 'customer' && 'Shown on their statement' : 'Optional') || undefined}>
          <TextInput value={description} onChange={setDescription} maxLength={200} placeholder={paying ? 'e.g. Cheque number' : config.examples[type]} />
        </Field>
        {moneyWords && !paying ? (
          <Choice
            label="Did money change hands?"
            value={moved}
            onChange={setMoved}
            options={[{ value: 'no', label: moneyWords[0] }, { value: 'yes', label: moneyWords[1] }]}
          />
        ) : null}
        {withMoney ? (
          <>
            <MethodField value={method} onChange={setMethod} />
            <p className="hint">
              {paying ? 'This pays your oldest purchases first. Anything extra is kept as an advance.' : `The cash book also shows this as ${moneyWords[2]}.`}
            </p>
          </>
        ) : null}
        {moneyWords ? null : (
          <p className="hint">
            Did they pay you? Use <Link className="link-btn" to={withParams('/org/payments/new', { customer: id })} replace>Receive payment</Link> instead, so the money is in the cash book.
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
      {choosing ? <Picker savedOnly onPick={(row) => setId(row[idField])} onClose={() => setChoosing(false)} /> : null}
    </Page>
  );
}

/** /org/entries/new, with ?customer=ID, or with ?supplier=ID and &pay=1 for a payment. */
export default function EntryForm() {
  const [params] = useSearchParams();
  const customer = params.get('customer');
  const supplier = params.get('supplier');
  const [party, setParty] = useState(supplier ? 'supplier' : 'customer');
  return (
    <EntryEditor
      key={party}
      party={party}
      startId={supplier || customer}
      paying={Boolean(supplier && params.get('pay'))}
      partyChoice={customer || supplier ? null : <Choice label="Whose account" value={party} onChange={setParty} options={PARTY_CHOICES} />}
    />
  );
}
