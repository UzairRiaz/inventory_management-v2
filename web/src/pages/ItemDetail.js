import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Page, useGoBack } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { DeleteSheet } from '../components/Sheet';
import { usePages } from '../data';
import { isRaw, isService, useStock } from '../stock';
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
  const [open, setOpen] = useState(null);
  const goBack = useGoBack('/org/stock');
  const item = stock.data?.byId.get(id);
  const service = isService(item);
  const word = service ? 'service' : 'item';

  return (
    <Page title={item?.name || 'Item'} back="/org/stock">
      <Loaded query={stock}>
        {({ warehouses }) =>
          !item ? (
            <Empty
              title="This item is not in your list"
              action={canManage ? <Link className="btn" to="/org/deleted?show=item">See deleted items</Link> : null}
            />
          ) : (
            <>
              <div className="figures">
                {service ? null : <div><span>In stock</span><strong className={item.isLow ? 'warn-text' : ''}>{formatNumber(item.quantity)}{item.isLow ? ' (low)' : ''}</strong></div>}
                {isRaw(item) ? null : <div><span>Selling price</span><strong>{formatMoney(item.sellingPrice)}</strong></div>}
                {item.manufacturingPrice !== undefined ? <div><span>Cost price</span><strong>{formatMoney(item.manufacturingPrice)}</strong></div> : null}
              </div>
              {service ? <p className="hint">A service has no stock. Add it to any sale.</p> : null}
              {service && !canManage ? null : (
                <div className="actions">
                  {service ? null : <Link className="btn primary" to={`/org/stock/adjust?item=${id}`}>{canManage ? 'Adjust stock' : 'Request change'}</Link>}
                  {canManage ? <button type="button" className="btn" onClick={() => setOpen('edit')}>Edit {word}</button> : null}
                </div>
              )}
              <Facts
                items={[
                  ...(service ? [] : warehouses).map((row) => [row.name, formatNumber(item.places[row._id] || 0)]),
                  ['Warn at', item.reorderLevel != null && formatNumber(item.reorderLevel)],
                  ['Code', item.sku],
                  ['Tags', item.tags?.join(', ')],
                ]}
              />
              {canManage ? <button type="button" className="btn danger-text" onClick={() => setOpen('delete')}>Delete {word}</button> : null}
              {service ? null : <History itemId={id} />}
              {open === 'edit' ? <ItemSheet item={item} onClose={() => setOpen(null)} /> : null}
              {open === 'delete' ? <DeleteSheet kind="item" record={item} onClose={() => setOpen(null)} onDone={goBack} /> : null}
            </>
          )
        }
      </Loaded>
    </Page>
  );
}
