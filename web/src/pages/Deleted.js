import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Empty, Loaded } from '../components/Feedback';
import { Chips, SearchBox } from '../components/Form';
import { Icon } from '../components/Icon';
import { Page } from '../components/Layout';
import { DayList, Facts, Row } from '../components/List';
import { BringBack, Sheet } from '../components/Sheet';
import { useGet } from '../data';
import { formatDateTime, formatTime } from '../utils/dates';
import { matches } from '../utils/format';
import { useUrlState } from '../utils/hooks';

const KINDS = {
  item: { label: 'Item', plural: 'Items', icon: 'stock', detail: 'Code' },
  customer: { label: 'Customer', plural: 'Customers', icon: 'customers', detail: 'Phone' },
  supplier: { label: 'Supplier', plural: 'Suppliers', icon: 'supplier', detail: 'Phone' },
  warehouse: { label: 'Warehouse', plural: 'Warehouses', icon: 'warehouse', detail: 'Location' },
};
const OPTIONS = [{ value: 'all', label: 'All' }, ...Object.entries(KINDS).map(([value, { plural }]) => ({ value, label: plural }))];

function DeletedSheet({ record, onClose }) {
  const { kind, _id, name, detail, deletedAt, deletedBy } = record;
  return (
    <Sheet title={name} onClose={onClose}>
      <Facts
        items={[
          ['Kind', KINDS[kind].label],
          [KINDS[kind].detail, detail],
          ['Deleted', formatDateTime(deletedAt)],
          ['By', deletedBy],
        ]}
      />
      {kind === 'customer' ? <Link className="link-btn" to={`/org/customers/${_id}`} replace>See old sales and payments</Link> : null}
      <BringBack kind={kind} record={record} onDone={onClose} />
    </Sheet>
  );
}

/** Everything that was deleted, newest first. Nothing here is ever removed for good. */
export default function Deleted() {
  const [show, setShow] = useUrlState('show', 'all');
  const [search, setSearch] = useUrlState('q');
  const [open, setOpen] = useState(null);
  const query = useGet('/deleted');
  return (
    <Page title="Deleted" back="/org/menu">
      <p className="hint">Tap one to bring it back. There is no time limit.</p>
      <SearchBox value={search} onChange={setSearch} placeholder="Search deleted" />
      <Chips label="Show" value={show} onChange={setShow} options={OPTIONS} />
      <Loaded query={query}>
        {(records) => {
          const rows = records.filter((row) => (show === 'all' || row.kind === show) && matches(search.trim(), row.name, row.detail));
          if (records.length === 0) return <Empty title="Nothing deleted">Items, customers, suppliers and warehouses you delete come here.</Empty>;
          if (rows.length === 0) return <Empty title="Nothing to show" />;
          return (
            <DayList rows={rows} dateOf={(row) => row.deletedAt}>
              {(row) => (
                <Row
                  key={row._id}
                  leading={<span className="row-icon"><Icon name={KINDS[row.kind].icon} /></span>}
                  title={row.name}
                  sub={[KINDS[row.kind].label, row.detail, formatTime(row.deletedAt), row.deletedBy].filter(Boolean).join(' · ')}
                  onClick={() => setOpen(row)}
                />
              )}
            </DayList>
          );
        }}
      </Loaded>
      {open ? <DeletedSheet record={open} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}
