import React from 'react';
import { Link } from 'react-router-dom';
import { withParams } from '../api';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Chips, SearchBox } from '../components/Form';
import { Page } from '../components/Layout';
import { DayList, Row } from '../components/List';
import { usePages } from '../data';
import { formatDate } from '../utils/dates';
import { formatMoney, formatNumber } from '../utils/format';
import { useSettled, useUrlState } from '../utils/hooks';

export function PurchaseRow({ purchase, showDate }) {
  const due = Number(purchase.remainingAmount || 0);
  const status = () => {
    if (purchase.status === 'void') return 'Cancelled';
    if (due > 0) return <span className="warn-text">{formatMoney(due)} due</span>;
    return <span className="good-text">Paid</span>;
  };
  return (
    <Row
      to={`/org/purchases/${purchase._id}`}
      title={purchase.item?.name || 'Item'}
      sub={[
        showDate && formatDate(purchase.purchasedAt),
        `${formatNumber(purchase.quantity)} × ${formatMoney(purchase.unitPrice)}`,
        !showDate && purchase.supplier,
      ]
        .filter(Boolean)
        .join(' · ')}
      end={formatMoney(purchase.totalAmount)}
      endSub={status()}
    />
  );
}

export default function Purchases() {
  const [show, setShow] = useUrlState('show', 'all');
  const [search, setSearch] = useUrlState('q');
  const query = usePages(withParams('/purchases', { filter: show === 'all' ? '' : show, q: useSettled(search.trim()) }));

  return (
    <Page title="Purchases" back="/org/menu" action={<Link className="btn primary small" to="/org/purchases/new">New</Link>}>
      <SearchBox value={search} onChange={setSearch} placeholder="Search by item or supplier" />
      <Chips
        label="Show"
        value={show}
        onChange={setShow}
        options={[{ value: 'all', label: 'All' }, { value: 'unpaid', label: 'Unpaid' }, { value: 'void', label: 'Cancelled' }]}
      />
      <Loaded query={query}>
        {(purchases) =>
          purchases.length === 0 ? <Empty title={search || show !== 'all' ? 'No purchases match' : 'No purchases yet'} /> : (
            <DayList rows={purchases} dateOf={(purchase) => purchase.purchasedAt}>
              {(purchase) => <PurchaseRow key={purchase._id} purchase={purchase} />}
            </DayList>
          )
        }
      </Loaded>
      <LoadMore query={query} />
    </Page>
  );
}
