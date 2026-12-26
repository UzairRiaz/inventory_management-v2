import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded } from '../components/Feedback';
import { Icon } from '../components/Icon';
import { Page } from '../components/Layout';
import { List, Row } from '../components/List';
import { useGet } from '../data';
import { formatMoney, plural } from '../utils/format';
import { SaleRow } from './Sales';
import WhatsNew from './WhatsNew';

const icon = (name) => <span className="row-icon"><Icon name={name} /></span>;

export default function Home() {
  const { user, canManage } = useAuth();
  const query = useGet('/dashboard');

  return (
    <Page title={user.organizationName || 'Home'}>
      <WhatsNew />
      <Loaded query={query}>
        {({ toReceive, toPay, today, lowStock, pendingRequests, recentSales }) => (
          <>
            <div className="balances">
              <Link className="balance" to="/org/customers?show=owing">
                <div className="balance-label">To receive</div>
                <div className="balance-amount">{formatMoney(toReceive.total)}</div>
                <div className="balance-sub">{toReceive.customers ? `from ${plural(toReceive.customers, 'customer')}` : 'Nobody owes you'}</div>
              </Link>
              {toPay ? (
                <Link className="balance" to="/org/purchases?show=unpaid">
                  <div className="balance-label">To pay suppliers</div>
                  <div className="balance-amount">{formatMoney(toPay.total)}</div>
                </Link>
              ) : null}
            </div>

            <div className="actions">
              <Link className="btn primary" to="/org/sales/new">New sale</Link>
              <Link className="btn" to="/org/payments/new">Receive payment</Link>
            </div>

            <List title="Today">
              <div className="figures" style={{ border: 0 }}>
                <div><span>{plural(today.salesCount, 'sale')}</span><strong>{formatMoney(today.sales)}</strong></div>
                <div><span>Cash received</span><strong>{formatMoney(today.cashIn)}</strong></div>
              </div>
            </List>

            {pendingRequests > 0 || lowStock.length > 0 ? (
              <List title="Needs attention">
                {pendingRequests > 0 ? (
                  <Row
                    to="/org/stock"
                    leading={icon('history')}
                    title={plural(pendingRequests, 'stock request')}
                    sub={canManage ? 'Waiting for your approval' : 'Waiting for a manager'}
                  />
                ) : null}
                {lowStock.length > 0 ? (
                  <Row
                    to="/org/stock?show=low"
                    leading={icon('alert')}
                    title={`${plural(lowStock.length, 'item')} running low`}
                    sub={lowStock.slice(0, 3).map((item) => item.name).join(', ')}
                  />
                ) : null}
              </List>
            ) : null}

            {recentSales.length > 0 ? (
              <List title="Latest sales" action={<Link className="link-btn" to="/org/sales">All sales</Link>}>
                {recentSales.map((sale) => <SaleRow key={sale._id} sale={sale} showDate />)}
              </List>
            ) : (
              <Empty title="No sales yet">Your sales will appear here.</Empty>
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}
