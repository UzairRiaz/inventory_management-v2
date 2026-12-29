import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote, Loaded } from '../components/Feedback';
import { Field, MethodField, MoneyInput, TextInput } from '../components/Form';
import { Icon } from '../components/Icon';
import { Page } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { FormSheet, VoidSheet } from '../components/Sheet';
import { useGet, useSave } from '../data';
import { isService } from '../stock';
import { formatDate, formatDateTime } from '../utils/dates';
import { downloadFile } from '../utils/download';
import { billNumber, formatMoney, formatNumber, money, unusualMethod } from '../utils/format';
import PaymentSheet from './PaymentSheet';

/** For old credit sales to a name that was never saved as a customer. */
function SalePaymentSheet({ sale, onClose }) {
  const { api } = useAuth();
  const { busy, error, save } = useSave();
  const [amount, setAmount] = useState(String(sale.remainingAmount));
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const submit = async () => {
    const saved = await save({ amount: Number(amount), method, note }, (body) => api.post(`/sales/${sale._id}/payments`, body), 'Payment saved');
    if (saved) onClose();
  };
  return (
    <FormSheet title="Receive payment" onClose={onClose} onSubmit={submit} busy={busy} error={error} submitLabel="Save payment">
      <Field label="Amount received" hint={`Owes ${formatMoney(sale.remainingAmount)}`}><MoneyInput value={amount} onChange={setAmount} /></Field>
      <MethodField value={method} onChange={setMethod} />
      <Field label="Note" hint="Optional"><TextInput value={note} onChange={setNote} /></Field>
    </FormSheet>
  );
}

function BillButton({ sale }) {
  const { api, user } = useAuth();
  const customerId = sale.customer?._id;
  const [state, setState] = useState('ready');

  const download = async () => {
    setState('busy');
    try {
      // Loaded on the first bill, so that opening the app stays fast.
      const [{ createBill }, shop, account] = await Promise.all([
        import('../bill'),
        api.get('/shop'),
        customerId ? api.get(`/customers/${customerId}/account`) : null,
      ]);
      const bill = await createBill({ sale, account, shop: { ...shop, name: shop.name || user.organizationName || 'Bill' } });
      downloadFile(bill, `Bill ${billNumber(sale)} ${sale.customer?.name || sale.customerName}.pdf`);
      setState('ready');
    } catch {
      setState('failed');
    }
  };

  return (
    <>
      <button type="button" className="btn" onClick={download} disabled={state === 'busy'}>
        <Icon name="download" size={18} />{state === 'busy' ? 'Preparing…' : 'Download bill'}
      </button>
      {state === 'failed' ? <ErrorNote message="The bill could not be made. Check your connection and try again." /> : null}
    </>
  );
}

function paymentLine({ fromAdvance, receivedBy, method, note }) {
  if (fromAdvance) return 'From the customer’s advance';
  return [receivedBy && `Received by ${receivedBy}`, unusualMethod(method), note].filter(Boolean).join(' · ');
}

function SaleView({ sale }) {
  const { api, canManage } = useAuth();
  const [open, setOpen] = useState(null);
  const isVoid = sale.status === 'void';
  const due = Number(sale.remainingAmount || 0);
  const customerId = sale.customer?._id;

  const balanceText = () => {
    if (isVoid) return 'Cancelled';
    return due > 0 ? `${formatMoney(due)} still due` : 'Paid in full';
  };

  return (
    <>
      <div className={`balance ${isVoid ? 'void' : ''} ${!isVoid && due <= 0 ? 'settled' : ''}`}>
        <div className="balance-label">{sale.customer?.name || sale.customerName}</div>
        <div className="balance-amount">{formatMoney(sale.sellingTotal)}</div>
        <div className="balance-sub">{balanceText()}</div>
      </div>

      {!isVoid && due > 0 ? (
        customerId ? (
          <Link className="btn primary" to={`/org/payments/new?customer=${customerId}`}>Receive payment</Link>
        ) : (
          <button type="button" className="btn primary" onClick={() => setOpen('pay')}>Receive payment</button>
        )
      ) : null}

      {!isVoid ? <BillButton sale={sale} /> : null}

      <List title="Items">
        {sale.items.map((line) => (
          <Row
            key={line.item?._id}
            title={line.item?.name || 'Item'}
            sub={`${formatNumber(line.quantity)} × ${formatMoney(line.unitSellingPrice)}`}
            end={formatMoney(line.lineSellingTotal)}
          />
        ))}
        {sale.discount > 0 ? (
          <>
            <Row title="Discount" sub={`From ${formatMoney(money(sale.sellingTotal + sale.discount))}`} end={`− ${formatMoney(sale.discount)}`} />
            <div className="line-total"><span>Total</span><span>{formatMoney(sale.sellingTotal)}</span></div>
          </>
        ) : null}
      </List>

      {sale.payments.length > 0 ? (
        <List title="Payments">
          {sale.payments.map((payment) => (
            <Row
              key={payment._id}
              title={formatDateTime(payment.paidAt)}
              sub={paymentLine(payment)}
              end={formatMoney(payment.amount)}
              onClick={() => setOpen({ payment })}
            />
          ))}
        </List>
      ) : null}

      <Facts
        items={[
          ['Bill no.', billNumber(sale)],
          ['Date', formatDateTime(sale.soldAt)],
          ['Warehouse', sale.warehouse?.name],
          ['Customer', customerId ? <Link className="link-btn" to={`/org/customers/${customerId}`}>Open account</Link> : 'Not saved'],
          ['Cost', sale.manufacturingTotal !== undefined && formatMoney(sale.manufacturingTotal)],
          ['Profit', sale.profit !== undefined && formatMoney(sale.profit)],
          ['Cancelled', isVoid && `${formatDate(sale.voidedAt)} by ${sale.voidedBy}`],
          ['Reason', sale.voidReason],
        ]}
      />

      {canManage && !isVoid ? (
        <div className="actions">
          <Link className="btn" to={`/org/sales/${sale._id}/edit`}>Edit sale</Link>
          <button type="button" className="btn danger-text" onClick={() => setOpen('void')}>Cancel sale</button>
        </div>
      ) : null}

      {open === 'pay' ? <SalePaymentSheet sale={sale} onClose={() => setOpen(null)} /> : null}
      {open === 'void' ? (
        <VoidSheet
          title="Cancel sale"
          path={`/sales/${sale._id}/void`}
          send={api.post}
          effect={
            sale.items.every((line) => isService(line.item))
              ? 'The money leaves your totals.'
              : 'The goods go back into stock and the money leaves your totals.'
          }
          message="Sale cancelled"
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open?.payment ? (
        <PaymentSheet
          payment={{
            ...open.payment,
            id: open.payment._id,
            sale: sale._id,
            date: open.payment.paidAt,
            customerName: sale.customerName,
            fixed: isVoid || sale.paymentType === 'cash',
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

export default function SaleDetail() {
  const { id } = useParams();
  const query = useGet(`/sales/${id}`);
  return (
    <Page title="Sale" back="/org/sales">
      <Loaded query={query}>{(sale) => <SaleView sale={sale} />}</Loaded>
    </Page>
  );
}
