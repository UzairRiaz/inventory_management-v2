import React, { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Loaded } from '../components/Feedback';
import { Field, MethodField, MoneyInput, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { FormSheet, VoidSheet } from '../components/Sheet';
import { useGet, useSave } from '../data';
import { formatDate, formatDateTime, fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { formatMoney, formatNumber, unusualMethod } from '../utils/format';

function PaySheet({ purchase, onClose }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [amount, setAmount] = useState(String(purchase.remainingAmount));
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const submit = async () => {
    if (!(Number(amount) > 0)) return setError('Enter the amount paid');
    const saved = await save({ amount: Number(amount), method, note }, (body) => api.post(`/purchases/${purchase._id}/payments`, body), 'Payment saved');
    if (saved) onClose();
    return undefined;
  };
  return (
    <FormSheet title="Pay supplier" onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel="Save payment">
      <Field label="Amount paid" hint={`${formatMoney(purchase.remainingAmount)} due`}><MoneyInput value={amount} onChange={setAmount} /></Field>
      <MethodField value={method} onChange={setMethod} />
      <Field label="Note" hint="Optional"><TextInput value={note} onChange={setNote} placeholder="e.g. Cheque number" /></Field>
    </FormSheet>
  );
}

function EditSheet({ purchase, onClose }) {
  const { api } = useAuth();
  const { busy, error, save } = useSave();
  const startDate = toDateTimeInput(purchase.purchasedAt);
  const [supplier, setSupplier] = useState(purchase.supplier || '');
  const [note, setNote] = useState(purchase.note || '');
  const [purchasedAt, setPurchasedAt] = useState(startDate);
  const submit = async () => {
    const payload = {
      ...(!purchase.vendor && { supplier }),
      note,
      ...(purchasedAt && purchasedAt !== startDate && { purchasedAt: fromDateTimeInput(purchasedAt) }),
    };
    if (await save(payload, (body) => api.put(`/purchases/${purchase._id}`, body), 'Purchase updated')) onClose();
  };
  return (
    <FormSheet title="Edit purchase" onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      {purchase.vendor ? null : <Field label="Supplier"><TextInput value={supplier} onChange={setSupplier} /></Field>}
      <Field label="Note"><TextInput value={note} onChange={setNote} /></Field>
      <Field label="Date">
        <input className="input" type="datetime-local" value={purchasedAt} onChange={(event) => setPurchasedAt(event.target.value)} />
      </Field>
      <p className="hint">To correct the item, quantity or price, cancel this purchase and enter it again.</p>
    </FormSheet>
  );
}

function PurchaseView({ purchase }) {
  const { api } = useAuth();
  const [open, setOpen] = useState(null);
  const close = () => setOpen(null);
  const isVoid = purchase.status === 'void';
  const due = Number(purchase.remainingAmount || 0);
  const status = () => {
    if (isVoid) return 'Cancelled';
    return due > 0 ? `${formatMoney(due)} still to pay` : 'Paid in full';
  };

  return (
    <>
      <div className={`balance ${isVoid ? 'void' : ''} ${!isVoid && due <= 0 ? 'settled' : ''}`}>
        <div className="balance-label">{purchase.item?.name}</div>
        <div className="balance-amount">{formatMoney(purchase.totalAmount)}</div>
        <div className="balance-sub">{status()}</div>
      </div>
      {!isVoid && due > 0 ? <button type="button" className="btn primary" onClick={() => setOpen('pay')}>Pay supplier</button> : null}

      <Facts
        items={[
          ['Quantity', `${formatNumber(purchase.quantity)} × ${formatMoney(purchase.unitPrice)}`],
          ['Supplier', purchase.vendor?.name || purchase.supplier],
          ['Warehouse', purchase.warehouse?.name],
          ['Date', formatDateTime(purchase.purchasedAt)],
          ['Note', purchase.note],
          ['Cancelled', isVoid && `${formatDate(purchase.voidedAt)} by ${purchase.voidedBy}`],
          ['Reason', purchase.voidReason],
        ]}
      />

      {purchase.payments.length > 0 ? (
        <List title="Payments">
          {purchase.payments.map((payment) => (
            <Row
              key={payment._id}
              title={formatDateTime(payment.paidAt)}
              sub={payment.fromAdvance ? 'From the supplier’s account' : [payment.recordedBy && `Recorded by ${payment.recordedBy}`, unusualMethod(payment.method), payment.note].filter(Boolean).join(' · ')}
              end={formatMoney(payment.amount)}
              onClick={isVoid || payment.fromAdvance ? undefined : () => setOpen({ payment })}
            />
          ))}
        </List>
      ) : null}

      {isVoid ? null : (
        <div className="actions">
          <button type="button" className="btn" onClick={() => setOpen('edit')}>Edit details</button>
          <button type="button" className="btn danger-text" onClick={() => setOpen('void')}>Cancel purchase</button>
        </div>
      )}

      {open === 'pay' ? <PaySheet purchase={purchase} onClose={close} /> : null}
      {open === 'edit' ? <EditSheet purchase={purchase} onClose={close} /> : null}
      {open === 'void' ? (
        <VoidSheet
          title="Cancel purchase"
          path={`/purchases/${purchase._id}/void`}
          send={api.post}
          effect={`${formatNumber(purchase.quantity)} units leave stock and the money paid goes back into your totals.${purchase.payments.some((payment) => payment.fromAdvance) ? ' What came from the supplier’s account goes back there.' : ''}`}
          message="Purchase cancelled"
          onClose={close}
        />
      ) : null}
      {open?.payment ? (
        <VoidSheet
          title="Cancel payment"
          path={`/purchases/${purchase._id}/payments/${open.payment._id}/void`}
          send={api.post}
          effect={`${formatMoney(open.payment.amount)} becomes due to the supplier again.`}
          message="Payment cancelled"
          onClose={close}
        />
      ) : null}
    </>
  );
}

export default function PurchaseDetail() {
  const { id } = useParams();
  const query = useGet(`/purchases/${id}`);
  return (
    <Page title="Purchase" back="/org/purchases">
      <Loaded query={query}>{(purchase) => <PurchaseView purchase={purchase} />}</Loaded>
    </Page>
  );
}
