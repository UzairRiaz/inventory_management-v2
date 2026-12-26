import React from 'react';
import { Link } from 'react-router-dom';
import { withParams } from '../api';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Chips, SearchBox } from '../components/Form';
import { Page } from '../components/Layout';
import { DayList, Row } from '../components/List';
import { usePages } from '../data';
import { formatDateTime, formatTime } from '../utils/dates';
import { formatMoney } from '../utils/format';
import { useSettled, useUrlState } from '../utils/hooks';

export function SaleRow({ sale, showDate }) {
  const due = Number(sale.remainingAmount || 0);
  const status = () => {
    if (sale.status === 'void') return 'Cancelled';
    if (due > 0) return <span className="warn-text">{formatMoney(due)} due</span>;
    return <span className="good-text">Paid</span>;
  };
  return (
    <Row
      to={`/org/sales/${sale._id}`}
      title={sale.customerName}
      sub={showDate ? formatDateTime(sale.soldAt) : formatTime(sale.soldAt)}
      end={formatMoney(sale.sellingTotal)}
      endSub={status()}
    />
  );
}

export default function Sales() {
  const [show, setShow] = useUrlState('show', 'all');
  const [search, setSearch] = useUrlState('q');
  const query = usePages(withParams('/sales', { filter: show === 'all' ? '' : show, q: useSettled(search.trim()) }));

  return (
    <Page title="Sales" action={<Link className="btn primary small" to="/org/sales/new">New sale</Link>}>
      <SearchBox value={search} onChange={setSearch} placeholder="Search by customer" />
      <Chips
        label="Show"
        value={show}
        onChange={setShow}
        options={[
          { value: 'all', label: 'All' },
          { value: 'unpaid', label: 'Unpaid' },
          { value: 'cash', label: 'Paid in full' },
          { value: 'void', label: 'Cancelled' },
        ]}
      />
      <Loaded query={query}>
        {(sales) =>
          sales.length === 0 ? (
            <Empty title={search || show !== 'all' ? 'No sales match' : 'No sales yet'} />
          ) : (
            <DayList rows={sales} dateOf={(sale) => sale.soldAt}>
              {(sale) => <SaleRow key={sale._id} sale={sale} />}
            </DayList>
          )
        }
      </Loaded>
      <LoadMore query={query} />
    </Page>
  );
}
