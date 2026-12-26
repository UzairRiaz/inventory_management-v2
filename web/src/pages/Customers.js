import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { withParams } from '../api';
import { Empty, Loaded } from '../components/Feedback';
import { Chips, SearchBox } from '../components/Form';
import { Page } from '../components/Layout';
import { List, Row } from '../components/List';
import { CustomerSheet } from '../components/Pickers';
import { useGet } from '../data';
import { formatDate } from '../utils/dates';
import { formatMoney, matches, plural } from '../utils/format';
import { useUrlState } from '../utils/hooks';

export default function Customers() {
  const navigate = useNavigate();
  const [show, setShow] = useUrlState('show', 'all');
  const [search, setSearch] = useUrlState('q');
  const [adding, setAdding] = useState(false);
  const query = useGet('/customers/balances');
  const add = <button type="button" className="btn small" onClick={() => setAdding(true)}>Add customer</button>;

  return (
    <Page title="Customers" action={add}>
      <SearchBox value={search} onChange={setSearch} placeholder="Search by name or phone" />
      <Chips
        label="Show"
        value={show}
        onChange={setShow}
        options={[{ value: 'all', label: 'All' }, { value: 'owing', label: 'Owe you money' }]}
      />
      <Loaded query={query}>
        {(customers) => {
          const found = customers.filter((row) => matches(search.trim(), row.name, row.phone) && (show === 'all' || row.total > 0));
          const rows = show === 'owing' ? [...found].sort((a, b) => b.total - a.total) : found;
          const owed = rows.reduce((sum, row) => sum + Math.max(0, row.total), 0);
          if (customers.length === 0) return <Empty title="No customers yet">Add the people you sell to on credit.</Empty>;
          if (rows.length === 0) return <Empty title={search ? 'No customers match' : 'Nobody owes you anything'} />;
          return (
            <List title={plural(rows.length, 'customer')} action={owed > 0 ? <strong>{formatMoney(owed)}</strong> : null}>
              {rows.map((row) => (
                <Row
                  key={row.customerId || row.name}
                  to={row.customerId ? `/org/customers/${row.customerId}` : withParams('/org/customers/unsaved', { name: row.name })}
                  title={row.name}
                  sub={row.customerId ? row.phone || (row.lastSaleAt && `Last sale ${formatDate(row.lastSaleAt)}`) : 'Not saved as a customer'}
                  end={row.total > 0 ? formatMoney(row.total) : undefined}
                  endSub={row.total > 0 ? 'owes' : <span className="good-text">Settled</span>}
                />
              ))}
            </List>
          );
        }}
      </Loaded>
      {adding ? <CustomerSheet onClose={() => setAdding(false)} onSaved={(customer) => navigate(`/org/customers/${customer._id}`, { replace: true })} /> : null}
    </Page>
  );
}
