import React from 'react';
import { Link } from 'react-router-dom';
import { withParams } from '../api';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Chips, SearchBox } from '../components/Form';
import { Page } from '../components/Layout';
import { DayList, Row } from '../components/List';
import { usePages } from '../data';
import { formatDate, formatTime } from '../utils/dates';
import { formatMoney } from '../utils/format';
import { useSettled, useUrlState } from '../utils/hooks';

/** The last day has passed. It can still be sold, because that is up to the shop. */
export const isExpired = ({ validUntil }) => Boolean(validUntil) && new Date(validUntil) < new Date();

const EMPTY = { open: 'No open quotations', sold: 'No quotations sold yet', void: 'No cancelled quotations' };

function statusOf(quotation) {
  if (quotation.status === 'void') return 'Cancelled';
  if (quotation.sale) return <span className="good-text">Sold</span>;
  if (isExpired(quotation)) return <span className="warn-text">Expired</span>;
  return quotation.validUntil ? `Until ${formatDate(quotation.validUntil)}` : 'Open';
}

export default function Quotations() {
  const [show, setShow] = useUrlState('show', 'open');
  const [search, setSearch] = useUrlState('q');
  const query = usePages(withParams('/quotations', { filter: show, q: useSettled(search.trim()) }));

  return (
    <Page title="Quotations" back="/org/menu" action={<Link className="btn primary small" to="/org/quotations/new">New quotation</Link>}>
      <SearchBox value={search} onChange={setSearch} placeholder="Search by customer" />
      <Chips
        label="Show"
        value={show}
        onChange={setShow}
        options={[{ value: 'open', label: 'Open' }, { value: 'sold', label: 'Sold' }, { value: 'void', label: 'Cancelled' }]}
      />
      <Loaded query={query}>
        {(quotations) =>
          quotations.length === 0 ? (
            <Empty title={search ? 'No quotations match' : EMPTY[show]}>
              {show === 'open' && !search ? 'Offer prices to a customer before they buy. Your stock and money do not change.' : null}
            </Empty>
          ) : (
            <DayList rows={quotations} dateOf={(row) => row.quotedAt}>
              {(row) => (
                <Row
                  key={row._id}
                  to={`/org/quotations/${row._id}`}
                  title={row.customerName}
                  sub={[formatTime(row.quotedAt), row.quotedBy].filter(Boolean).join(' · ')}
                  end={formatMoney(row.sellingTotal)}
                  endSub={statusOf(row)}
                />
              )}
            </DayList>
          )
        }
      </Loaded>
      <LoadMore query={query} />
    </Page>
  );
}
