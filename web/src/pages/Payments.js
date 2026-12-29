import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { withParams } from '../api';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { SearchBox } from '../components/Form';
import { Page } from '../components/Layout';
import { DayList, Row } from '../components/List';
import { usePages } from '../data';
import { formatTime } from '../utils/dates';
import { formatMoney, unusualMethod } from '../utils/format';
import { useSettled, useUrlState } from '../utils/hooks';
import PaymentSheet from './PaymentSheet';

function purpose({ atSale, parts }) {
  if (atSale) return 'With the sale';
  if (parts.length > 1) return `Split over ${parts.length}`;
  return { opening: 'Old balance', entry: 'Debit entry', advance: 'Advance' }[parts[0].kind] || 'Credit sale';
}

export default function Payments() {
  const [search, setSearch] = useUrlState('q');
  const [open, setOpen] = useState(null);
  const query = usePages(withParams('/receipts', { q: useSettled(search.trim()) }));

  return (
    <Page title="Payments received" back="/org/menu" action={<Link className="btn primary small" to="/org/payments/new">Receive</Link>}>
      <SearchBox value={search} onChange={setSearch} placeholder="Search by customer" />
      <Loaded query={query}>
        {(payments) =>
          payments.length === 0 ? <Empty title={search ? 'No payments match' : 'No payments yet'} /> : (
            <DayList rows={payments} dateOf={(payment) => payment.paidAt}>
              {(payment) => (
                <Row
                  key={payment._id}
                  onClick={() => setOpen(payment)}
                  title={payment.customerName}
                  sub={[formatTime(payment.paidAt), purpose(payment), unusualMethod(payment.method), !payment.atSale && payment.note].filter(Boolean).join(' · ')}
                  end={formatMoney(payment.amount)}
                />
              )}
            </DayList>
          )
        }
      </Loaded>
      <LoadMore query={query} />
      {open ? (
        <PaymentSheet
          payment={{
            ...open,
            id: open.parts[0].payment,
            date: open.paidAt,
            sale: open.parts[0].sale,
            fixed: open.atSale && !open.receipt && open.note === 'Full payment at sale',
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </Page>
  );
}
