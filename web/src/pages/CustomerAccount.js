import React, { useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { withParams } from '../api';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded, useToast } from '../components/Feedback';
import { Icon } from '../components/Icon';
import { Page } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { CustomerSheet } from '../components/Pickers';
import { useGet } from '../data';
import { formatDate } from '../utils/dates';
import { formatMoney, whatsAppLink } from '../utils/format';
import PaymentSheet from './PaymentSheet';
import { SaleRow } from './Sales';

const FIRST_LINES = 30;
const SHARED_LINES = 15;

/** Shows money taken with a sale on the sale's own line. */
function joinPaymentsAtSale(lines) {
  const joined = [];
  for (const line of lines) {
    const last = joined[joined.length - 1];
    if (line.kind === 'payment' && last?.kind === 'sale' && last.id === line.sale && last.date === line.date) {
      joined[joined.length - 1] = { ...last, paid: last.paid + line.paid, balance: line.balance };
    } else {
      joined.push(line);
    }
  }
  return joined;
}

function statementText({ customer, lines, startingBalance, total, shop }) {
  const shown = lines.slice(-SHARED_LINES);
  const before = lines.length > shown.length ? lines[lines.length - shown.length - 1].balance : startingBalance;
  const amounts = ({ charge, paid }) =>
    [charge > 0 && `sale ${formatMoney(charge)}`, paid > 0 && `paid ${formatMoney(paid)}`].filter(Boolean).join(', ');
  return [
    `Statement for ${customer.name}`,
    shop && `From ${shop}, ${formatDate(new Date())}`,
    '',
    `Balance before: ${formatMoney(before)}`,
    ...shown.map((line) => `${formatDate(line.date)}: ${amounts(line)}. Balance ${formatMoney(line.balance)}`),
    '',
    total > 0 ? `Amount due: ${formatMoney(total)}` : 'Nothing is due. Thank you!',
  ]
    .filter((line) => line !== undefined && line !== null)
    .join('\n');
}

function AccountView({ account }) {
  const { user, canManage } = useAuth();
  const toast = useToast();
  const [open, setOpen] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const { customer, summary, statement } = account;
  const total = summary.totalOutstanding;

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
        <div className="balance-label">{total > 0 ? 'Owes you' : 'Balance'}</div>
        <div className="balance-amount">{total > 0 ? formatMoney(total) : 'Nothing due'}</div>
        {summary.openingBalance > 0 ? <div className="balance-sub">Includes old balance of {formatMoney(summary.openingBalance)}</div> : null}
      </div>

      <div className="actions">
        {total > 0 ? <Link className="btn primary" to={`/org/payments/new?customer=${customer._id}`}>Receive payment</Link> : null}
        <Link className={`btn${total > 0 ? '' : ' primary'}`} to={`/org/sales/new?customer=${customer._id}`}>New sale</Link>
      </div>

      <div className="actions">
        {customer.phone ? <a className="btn small" href={`tel:${customer.phone.replace(/[^\d+]/g, '')}`}><Icon name="phone" size={18} />Call</a> : null}
        {customer.phone && total > 0 ? (
          <a className="btn small" href={whatsAppLink(customer.phone, reminder)} target="_blank" rel="noreferrer"><Icon name="message" size={18} />Remind</a>
        ) : null}
        <button type="button" className="btn small" onClick={share}><Icon name="share" size={18} />Statement</button>
      </div>

      {lines.length === 0 ? <Empty title="No sales or payments yet" /> : (
        <List title="Account history">
          {shown.map((line) =>
            line.kind === 'sale' ? (
              <Row
                key={line.id}
                to={`/org/sales/${line.id}`}
                title="Sale"
                sub={`${formatDate(line.date)}${line.paid > 0 ? ` · ${formatMoney(line.paid)} paid` : ''}`}
                end={formatMoney(line.charge)}
                endSub={`Balance ${formatMoney(line.balance)}`}
              />
            ) : (
              <Row
                key={line.id}
                onClick={() => setOpen(line)}
                title="Payment"
                sub={[formatDate(line.date), line.note].filter(Boolean).join(' · ')}
                end={<span className="good-text">− {formatMoney(line.paid)}</span>}
                endSub={`Balance ${formatMoney(line.balance)}`}
              />
            )
          )}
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
      {canManage ? <button type="button" className="btn" onClick={() => setOpen('edit')}>Edit customer</button> : null}

      {open === 'edit' ? <CustomerSheet customer={customer} onClose={() => setOpen(null)} /> : null}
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
