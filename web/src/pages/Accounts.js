import React from 'react';
import { Link } from 'react-router-dom';
import { withParams } from '../api';
import { BarList, ColumnChart } from '../components/Chart';
import { Empty, Loaded } from '../components/Feedback';
import { AccountTabs, Page } from '../components/Layout';
import { Badge, Facts } from '../components/List';
import { PeriodPicker, usePeriod } from '../components/Period';
import { useGet } from '../data';
import { formatDate, formatRange, previousRange } from '../utils/dates';
import { capitalize, formatMoney, formatNumber, money, plural } from '../utils/format';

const SALES_CHART = [
  { key: 'sales', label: 'Sales', color: 'var(--chart-sales)' },
  { key: 'profit', label: 'Profit on sales', color: 'var(--chart-profit)' },
];
const CASH_CHART = [
  { key: 'in', label: 'Money in', color: 'var(--chart-in)' },
  { key: 'out', label: 'Money out', color: 'var(--chart-out)' },
];
const MAX_KINDS = 7;

function Tile({ to, label, amount, sub }) {
  return (
    <Link className="tile" to={to}>
      <span>{label}</span>
      <strong>{amount}</strong>
      {sub ? <small>{sub}</small> : null}
    </Link>
  );
}

function Now() {
  return (
    <section>
      <div className="list-head"><h2>Now</h2></div>
      <Loaded query={useGet('/accounts/now')} rows={2}>
        {({ toReceive, toPay, stock, drawer }) => (
          <div className="tiles">
            <Tile to="/org/customers?show=owing" label="To receive" amount={formatMoney(toReceive.total)} sub={toReceive.customers > 0 && `from ${plural(toReceive.customers, 'customer')}`} />
            <Tile to="/org/suppliers" label="To pay suppliers" amount={formatMoney(toPay.total)} />
            <Tile to="/org/stock" label="Stock at cost" amount={formatMoney(stock.value)} sub={stock.withoutCost > 0 && `${plural(stock.withoutCost, 'item')} without a cost price`} />
            <Tile
              to="/org/closing"
              label="Cash in drawer"
              amount={drawer ? formatMoney(drawer.expected) : 'Not known'}
              sub={drawer ? `Last counted ${formatDate(drawer.countedAt)}` : 'Count it once to start'}
            />
          </div>
        )}
      </Loaded>
    </section>
  );
}

/** Such as "Rs 12,000 more than 1 – 30 Nov". Empty when there is nothing to compare with. */
function comparison(current, previous, range) {
  if (!previous || (previous.sales.totalSales === 0 && previous.expenses.total === 0)) return '';
  const difference = money(current.profitAfterExpenses - previous.profitAfterExpenses);
  if (difference === 0) return `Same as ${formatRange(range)}`;
  return `${formatMoney(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'} than ${formatRange(range)}`;
}

/** Where the sales came from. These add up to the sales total, and only matter to shops that sell services. */
const splitOf = ({ sellingTotal, servicesTotal, discountTotal }) =>
  servicesTotal > 0
    ? [
        ['From goods', formatMoney(money(sellingTotal + discountTotal - servicesTotal))],
        ['From services', formatMoney(servicesTotal)],
        ['Discounts given', discountTotal > 0 && formatMoney(-discountTotal)],
      ]
    : [];

/** One bar says nothing, and neither do empty ones. */
const worthDrawing = ({ rows }, series) => rows.length > 1 && rows.some((row) => series.some(({ key }) => row[key] !== 0));

function Profit({ data, compared }) {
  const { sales, expenses, ownerTook, profitAfterExpenses, chart } = data;
  return (
    <section>
      <div className="list-head"><h2>Profit after expenses</h2></div>
      <div className="card">
        <div className="card-amount">{formatMoney(profitAfterExpenses)} {profitAfterExpenses < 0 ? <Badge tone="bad">Loss</Badge> : null}</div>
        {compared ? <p className="card-sub">{compared}</p> : null}
        {worthDrawing(chart, SALES_CHART) ? <ColumnChart title="Sales and profit" series={SALES_CHART} {...chart} /> : null}
      </div>
      <Facts
        items={[
          ['Sales', `${formatMoney(sales.sellingTotal)} (${formatNumber(sales.totalSales)})`],
          ...splitOf(sales),
          ['Cost', formatMoney(-sales.manufacturingTotal)],
          ['Profit on sales', formatMoney(sales.profit)],
          ['Profit from each Rs 100 sold', sales.sellingTotal > 0 && formatMoney(Math.round((sales.profit / sales.sellingTotal) * 100))],
          ['Expenses', formatMoney(-expenses.total)],
          ['Profit after expenses', <strong key="profit">{formatMoney(profitAfterExpenses)}</strong>],
          ['Owner took money', ownerTook > 0 && formatMoney(ownerTook)],
        ]}
      />
      <p className="hint">
        Sales count when they are made, even if not paid yet. Balances you forgave and stock you wrote off are not taken off.
        {ownerTook > 0 ? ' Money the owner took does not lower the profit.' : ''}
      </p>
    </section>
  );
}

function Cash({ data, cashBook }) {
  const { cash, chart } = data;
  return (
    <section>
      <div className="list-head"><h2>Money in and out</h2><Link className="link-btn" to={cashBook()}>Open cash book</Link></div>
      {worthDrawing(chart, CASH_CHART) ? <div className="card"><ColumnChart title="Money in and out" series={CASH_CHART} {...chart} /></div> : null}
      <Facts
        items={[
          ['Money in', formatMoney(cash.in)],
          ['Money out', formatMoney(cash.out)],
          ['Difference', <strong key="difference">{formatMoney(money(cash.in - cash.out))}</strong>],
        ]}
      />
      <p className="hint">Counts money when it is received or paid.</p>
    </section>
  );
}

function Expenses({ data, cashBook }) {
  const { total, kinds } = data.expenses;
  // A single kind is shown by its name instead of as "All others".
  const shown = kinds.length > MAX_KINDS + 1 ? kinds.slice(0, MAX_KINDS) : kinds;
  const rows = shown.map((row) => ({
    label: capitalize(row.kind) || 'No kind chosen',
    amount: row.total,
    to: cashBook({ kind: row.kind || 'none' }),
  }));
  if (shown.length < kinds.length) {
    rows.push({ label: 'All others', amount: money(total - shown.reduce((sum, row) => sum + row.total, 0)) });
  }
  return (
    <section>
      <div className="list-head"><h2>Expenses by kind</h2>{total > 0 ? <strong>{formatMoney(total)}</strong> : null}</div>
      {rows.length > 0 ? (
        <BarList rows={rows} color="var(--chart-out)" />
      ) : (
        <Empty title="No expenses in this period">Add rent, salaries and bills to the cash book, so that your profit is right.</Empty>
      )}
      <p className="hint">Only what you add to the cash book yourself. Purchases are not here, because goods count as cost when they are sold.</p>
    </section>
  );
}

export default function Accounts() {
  const period = usePeriod();
  const before = previousRange(period.period, period.range);
  const query = useGet(withParams('/accounts/period', period.range), { keepPrevious: true });
  const previous = useGet(before && withParams('/accounts/period', before));

  /** The cash book for the same dates. */
  const cashBook = (filters) =>
    withParams('/org/cashbook', {
      ...(period.period !== 'month' && { period: period.period }),
      ...(period.period === 'custom' && period.range),
      ...filters,
    });

  return (
    <Page title="Accounts">
      <AccountTabs />
      <Now />
      <PeriodPicker {...period} />
      <Loaded query={query}>
        {(data) =>
          data.sales.totalSales === 0 && data.cash.in === 0 && data.cash.out === 0 ? (
            <Empty title="Nothing in this period">Your sales, payments and expenses will appear here.</Empty>
          ) : (
            <div className={query.isPlaceholderData ? 'stack stale' : 'stack'}>
              <Profit data={data} compared={query.isPlaceholderData ? '' : comparison(data, previous.data, before)} />
              <Cash data={data} cashBook={cashBook} />
              <Expenses data={data} cashBook={cashBook} />
            </div>
          )
        }
      </Loaded>
    </Page>
  );
}
