import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Page } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { usePages } from '../data';
import { useStock } from '../stock';
import { formatDateTime } from '../utils/dates';
import { formatMoney, formatNumber } from '../utils/format';
import ItemSheet from './ItemSheet';

const REASONS = {
  opening: 'Starting quantity',
  purchase: 'Purchase',
  purchase_void: 'Purchase cancelled',
  sale: 'Sale',
  sale_edit: 'Sale edited',
  sale_void: 'Sale cancelled',
  adjustment: 'Adjusted',
  request: 'Approved request',
};

function linkOf({ reason, reference }, canManage) {
  if (!reference) return undefined;
  if (reason.startsWith('sale')) return `/org/sales/${reference}`;
  if (reason.startsWith('purchase') && canManage) return `/org/purchases/${reference}`;
  return undefined;
}

function History({ itemId }) {
  const { canManage } = useAuth();
  const query = usePages(`/stock/movements?itemId=${itemId}`);
  return (
    <>
      <Loaded query={query} rows={3}>
        {(movements) =>
          movements.length === 0 ? <Empty title="No stock changes yet" /> : (
            <List title="Stock history">
              {movements.map((row) => (
                <Row
                  key={row._id}
                  to={linkOf(row, canManage)}
                  title={REASONS[row.reason] || row.reason}
                  sub={[formatDateTime(row.createdAt), row.warehouse?.name, row.note, row.by].filter(Boolean).join(' · ')}
                  end={<span className={row.delta > 0 ? 'good-text' : ''}>{row.delta > 0 ? '+' : '−'}{formatNumber(Math.abs(row.delta))}</span>}
                  endSub={`${formatNumber(row.balance)} left`}
                />
              ))}
            </List>
          )
        }
      </Loaded>
      <LoadMore query={query} />
    </>
  );
}

export default function ItemDetail() {
  const { id } = useParams();
  const { canManage } = useAuth();
  const stock = useStock();
  const [editing, setEditing] = useState(false);
  const item = stock.data?.byId.get(id);

  return (
    <Page title={item?.name || 'Item'} back="/org/stock">
      <Loaded query={stock}>
        {({ warehouses }) =>
          !item ? <Empty title="This item was not found" /> : (
            <>
              <div className="figures">
                <div><span>In stock</span><strong className={item.isLow ? 'warn-text' : ''}>{formatNumber(item.quantity)}{item.isLow ? ' (low)' : ''}</strong></div>
                {item.itemType === 'raw_material' ? null : <div><span>Selling price</span><strong>{formatMoney(item.sellingPrice)}</strong></div>}
                {item.manufacturingPrice !== undefined ? <div><span>Cost price</span><strong>{formatMoney(item.manufacturingPrice)}</strong></div> : null}
              </div>
              <div className="actions">
                <Link className="btn primary" to={`/org/stock/adjust?item=${id}`}>{canManage ? 'Adjust stock' : 'Request change'}</Link>
                {canManage ? <button type="button" className="btn" onClick={() => setEditing(true)}>Edit item</button> : null}
              </div>
              <Facts
                items={[
                  ...warehouses.map((row) => [row.name, formatNumber(item.places[row._id] || 0)]),
                  ['Warn at', item.reorderLevel != null && formatNumber(item.reorderLevel)],
                  ['Code', item.sku],
                  ['Tags', item.tags?.join(', ')],
                ]}
              />
              <History itemId={id} />
              {editing ? <ItemSheet item={item} onClose={() => setEditing(false)} /> : null}
            </>
          )
        }
      </Loaded>
    </Page>
  );
}
