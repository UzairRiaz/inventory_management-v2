import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded } from '../components/Feedback';
import { Chips, SearchBox } from '../components/Form';
import { Page } from '../components/Layout';
import { Badge, List, Row } from '../components/List';
import { isRaw, isService, useStock } from '../stock';
import { formatMoney, formatNumber, matches, plural } from '../utils/format';
import { useUrlState } from '../utils/hooks';
import ItemSheet from './ItemSheet';
import StockRequests from './StockRequests';

export default function Stock() {
  const { canManage } = useAuth();
  const navigate = useNavigate();
  const [show, setShow] = useUrlState('show', 'all');
  const [search, setSearch] = useUrlState('q');
  const [adding, setAdding] = useState(false);
  const stock = useStock();

  const quantityOf = (item) => (['all', 'low', 'raw', 'service'].includes(show) ? item.quantity : item.places[show] || 0);
  const isShown = (item) => {
    if (show === 'low') return item.isLow;
    if (show === 'raw') return isRaw(item);
    if (show === 'service') return isService(item);
    return show === 'all' || quantityOf(item) > 0;
  };

  return (
    <Page
      title="Stock"
      action={canManage ? <button type="button" className="btn small" onClick={() => setAdding(true)}>Add item</button> : null}
    >
      <StockRequests />
      <SearchBox value={search} onChange={setSearch} placeholder="Search items" />
      <Loaded query={stock}>
        {({ items, warehouses }) => {
          const rows = items.filter((item) => isShown(item) && matches(search.trim(), item.name, item.sku, ...(item.tags || [])));
          const options = [
            { value: 'all', label: 'All' },
            { value: 'low', label: `Low (${items.filter((item) => item.isLow).length})` },
            ...(items.some(isService) ? [{ value: 'service', label: 'Services' }] : []),
            ...(items.some(isRaw) ? [{ value: 'raw', label: 'Raw materials' }] : []),
            ...(warehouses.length > 1 ? warehouses.map((row) => ({ value: row._id, label: row.name })) : []),
          ];
          return (
            <>
              <Chips label="Show" value={show} onChange={setShow} options={options} />
              {rows.length === 0 ? (
                <Empty title={items.length === 0 ? 'No items yet' : 'Nothing to show'}>
                  {show === 'low' ? 'Set a low stock level on an item to be warned here.' : null}
                </Empty>
              ) : (
                <List title={plural(rows.length, show === 'service' ? 'service' : 'item')}>
                  {rows.map((item) => (
                    <Row
                      key={item._id}
                      to={`/org/stock/${item._id}`}
                      title={item.name}
                      sub={
                        <>
                          {isRaw(item) ? 'Raw material' : formatMoney(item.sellingPrice)}{' '}
                          {item.isLow ? <Badge tone="warn">Low</Badge> : null}
                        </>
                      }
                      end={isService(item) ? undefined : formatNumber(quantityOf(item))}
                      endSub={isService(item) ? 'Service' : 'in stock'}
                    />
                  ))}
                </List>
              )}
            </>
          );
        }}
      </Loaded>
      {adding ? <ItemSheet onClose={() => setAdding(false)} onSaved={(item) => navigate(`/org/stock/${item._id}`, { replace: true })} /> : null}
    </Page>
  );
}
