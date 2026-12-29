import React, { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { withParams } from '../api';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded, useToast } from '../components/Feedback';
import { Icon } from '../components/Icon';
import { Page, useGoBack } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { CustomerSheet } from '../components/Pickers';
import { BringBack, DeleteSheet, Sheet, VoidSheet } from '../components/Sheet';
import { useGet } from '../data';
import { formatDate, formatDateTime } from '../utils/dates';
import { formatBalance, formatMoney, methodName, unusualMethod, whatsAppLink } from '../utils/format';
import { joinPaymentsAtSale } from '../utils/statement';
import PaymentSheet from './PaymentSheet';
import { SaleRow } from './Sales';

const FIRST_LINES = 30;
const SHARED_LINES = 15;

function statementText({ customer, lines, startingBalance, total, shop }) {
  const shown = lines.slice(-SHARED_LINES);
  const before = lines.length > shown.length ? lines[lines.length - shown.length - 1].balance : startingBalance;
  const amounts = ({ kind, description, charge, paid }) => {
    if (kind === 'entry') return `${description}, ${charge > 0 ? `${formatMoney(charge)} added` : `${formatMoney(paid)} taken off`}`;
    return [charge > 0 && `sale ${formatMoney(charge)}`, paid > 0 && `paid ${formatMoney(paid)}`].filter(Boolean).join(', ');
  };
  return [
    `Statement for ${customer.name}`,
    shop && `From ${shop}, ${formatDate(new Date())}`,
    '',
    `Before: ${formatBalance(before)}`,
    ...shown.map((line) => `${formatDate(line.date)}: ${amounts(line)}. ${formatBalance(line.balance)}`),
    '',
    total > 0 && `Amount due: ${formatMoney(total)}`,
    total < 0 && `Nothing is due. You have an advance of ${formatMoney(-total)}.`,
    total === 0 && 'Nothing is due. Thank you!',
  ]
    .filter((line) => typeof line === 'string')
    .join('\n');
}

/** Details of a debit or credit, with Cancel for managers. */
function EntrySheet({ entry, customer, onClose }) {
  const { api, canManage } = useAuth();
  const [voiding, setVoiding] = useState(false);
  const isDebit = entry.type === 'debit';
  return (
    <Sheet title={isDebit ? 'Debit' : 'Credit'} onClose={onClose}>
      <Facts
        items={[
          ['Amount', formatMoney(entry.charge || entry.paid)],
          ['For', entry.description],
          ['Still due', entry.due > 0 && entry.due < entry.charge && formatMoney(entry.due)],
          ['Money given', entry.method && methodName(entry.method)],
          ['Date', formatDateTime(entry.date)],
          ['Added by', entry.addedBy],
        ]}
      />
      {canManage ? <button type="button" className="btn danger-text" onClick={() => setVoiding(true)}>Cancel entry</button> : null}
      {voiding ? (
        <VoidSheet
          title="Cancel entry"
          path={`/entries/${entry.id}/void`}
          send={api.post}
          effect={
            isDebit
              ? `${customer.name} no longer owes this amount.${entry.method ? ' The money given also leaves the cash book.' : ''}`
              : `${customer.name} owes this amount again.`
          }
          message="Entry cancelled"
          onClose={() => setVoiding(false)}
          onDone={onClose}
        />
      ) : null}
    </Sheet>
  );
}

function AccountView({ account }) {
  const { user, canManage } = useAuth();
  const toast = useToast();
  const goBack = useGoBack('/org/customers');
  const [open, setOpen] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const { customer, summary, statement } = account;
  const total = summary.balance;

  const lines = useMemo(() => joinPaymentsAtSale(statement.lines), [statement.lines]);
  const newestFirst = useMemo(() => [...lines].reverse(), [lines]);
  const shown = showAll ? newestFirst : newestFirst.slice(0, FIRST_LINES);

  const shop = user.organizationName;
  const reminder = `Assalam o alaikum ${customer.name}, your balance${shop ? ` at ${shop}` : ''} is ${formatMoney(total)}. Please pay when convenient. Thank you.`;

  const share = async () => {
    const text = statementText({ customer, lines, startingBalance: statement.startingBalance, total, shop });
    try {
      if (navigator.share) await navigator.share({ title: `Statement for ${customer.name}`, text });
      else {
        await navigator.clipboard.writeText(text);
        toast('Statement copied');
      }
    } catch (error) {
      if (error.name !== 'AbortError') window.open(whatsAppLink(customer.phone, text), '_blank', 'noopener');
    }
  };

  return (
    <>
      <div className={`balance${total > 0 ? '' : ' settled'}`}>
        <div className="balance-label">{total > 0 ? 'Owes you' : total < 0 ? 'Paid in advance' : 'Balance'}</div>
        <div className="balance-amount">{total === 0 ? 'Nothing due' : formatMoney(Math.abs(total))}</div>
        {total < 0 ? <div className="balance-sub">Used on the next credit sale</div> : null}
        {summary.openingBalance > 0 ? <div className="balance-sub">Includes old balance of {formatMoney(summary.openingBalance)}</div> : null}
      </div>

      {customer.deletedAt ? (
        <>
          <p className="note">Deleted on {formatDate(customer.deletedAt)} by {customer.deletedBy}. Not in your customer list.</p>
          {canManage ? <BringBack kind="customer" record={customer} /> : null}
        </>
      ) : (
        <div className="actions">
          <Link className={`btn${total > 0 ? ' primary' : ''}`} to={`/org/payments/new?customer=${customer._id}`}>Receive payment</Link>
          <Link className={`btn${total > 0 ? '' : ' primary'}`} to={`/org/sales/new?customer=${customer._id}`}>New sale</Link>
        </div>
      )}

      <div className="actions">
        {customer.phone ? <a className="btn small" href={`tel:${customer.phone.replace(/[^\d+]/g, '')}`}><Icon name="phone" size={18} />Call</a> : null}
        {customer.phone && total > 0 ? (
          <a className="btn small" href={whatsAppLink(customer.phone, reminder)} target="_blank" rel="noreferrer"><Icon name="message" size={18} />Remind</a>
        ) : null}
        <button type="button" className="btn small" onClick={share}><Icon name="share" size={18} />Statement</button>
      </div>

      {canManage && !customer.deletedAt ? (
        <Link className="btn block" to={`/org/entries/new?customer=${customer._id}`}>Debit or credit entry</Link>
      ) : null}

      {lines.length === 0 ? <Empty title="No sales or payments yet" /> : (
        <List title="Account history">
          {shown.map((line) => {
            if (line.kind === 'entry') {
              const isDebit = line.type === 'debit';
              return (
                <Row
                  key={line.id}
                  onClick={() => setOpen(line)}
                  title={line.description}
                  sub={`${formatDate(line.date)} · ${isDebit ? 'Debit' : 'Credit'}`}
                  end={isDebit ? formatMoney(line.charge) : <span className="good-text">− {formatMoney(line.paid)}</span>}
                  endSub={formatBalance(line.balance)}
                />
              );
            }
            return line.kind === 'sale' ? (
              <Row
                key={line.id}
                to={`/org/sales/${line.id}`}
                title="Sale"
                sub={`${formatDate(line.date)}${line.paid > 0 ? ` · ${formatMoney(line.paid)} paid` : ''}`}
                end={formatMoney(line.charge)}
                endSub={formatBalance(line.balance)}
              />
            ) : (
              <Row
                key={line.id}
                onClick={() => setOpen(line)}
                title="Payment"
                sub={[formatDate(line.date), unusualMethod(line.method), line.note].filter(Boolean).join(' · ')}
                end={<span className="good-text">− {formatMoney(line.paid)}</span>}
                endSub={formatBalance(line.balance)}
              />
            );
          })}
        </List>
      )}
      {newestFirst.length > shown.length ? <button type="button" className="btn block" onClick={() => setShowAll(true)}>Show all history</button> : null}

      <Facts
        items={[
          ['Phone', customer.phone],
          ['Address', customer.address],
          ['Email', customer.email],
          ['Total bought', formatMoney(summary.lifetimeSellingTotal)],
          ['Balance when added', statement.startingBalance > 0 && formatMoney(statement.startingBalance)],
        ]}
      />
      {canManage && !customer.deletedAt ? (
        <div className="actions">
          <button type="button" className="btn" onClick={() => setOpen('edit')}>Edit customer</button>
          <button type="button" className="btn danger-text" onClick={() => setOpen('delete')}>Delete customer</button>
        </div>
      ) : null}

      {open === 'edit' ? <CustomerSheet customer={customer} onClose={() => setOpen(null)} /> : null}
      {open === 'delete' ? <DeleteSheet kind="customer" record={customer} onClose={() => setOpen(null)} onDone={goBack} /> : null}
      {open?.kind === 'entry' ? <EntrySheet entry={open} customer={customer} onClose={() => setOpen(null)} /> : null}
      {open?.kind === 'payment' ? (
        <PaymentSheet
          payment={{ ...open, amount: open.paid, customer: customer._id, customerName: customer.name }}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

export default function CustomerAccount() {
  const { id } = useParams();
  const query = useGet(`/customers/${id}/account`);
  return (
    <Page title={query.data?.customer.name || 'Customer'} back="/org/customers">
      <Loaded query={query}>{(account) => <AccountView account={account} />}</Loaded>
    </Page>
  );
}

/** Credit sales from older versions, made to a name that was never saved. */
export function UnsavedCustomer() {
  const [params] = useSearchParams();
  const name = params.get('name') || '';
  const query = useGet(withParams('/sales/by-customer', { customerName: name }));
  return (
    <Page title={name} back="/org/customers">
      <p className="note">This name was typed on a sale and is not a saved customer. Open a sale to receive its payment.</p>
      <Loaded query={query}>
        {(sales) => {
          const rows = sales.filter((sale) => !sale.customer && sale.remainingAmount > 0);
          if (rows.length === 0) return <Empty title="Nothing due" />;
          return <List title="Unpaid sales">{rows.map((sale) => <SaleRow key={sale._id} sale={sale} showDate />)}</List>;
        }}
      </Loaded>
    </Page>
  );
}
