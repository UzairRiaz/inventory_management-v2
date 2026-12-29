import React from 'react';
import { Link } from 'react-router-dom';
import { withParams } from '../api';
import { Loaded } from '../components/Feedback';
import { Page } from '../components/Layout';
import { Facts } from '../components/List';
import { PeriodPicker, usePeriod } from '../components/Period';
import { useGet } from '../data';
import { formatMoney, formatNumber, money } from '../utils/format';

/** Where the sales came from. These add up to the sales total, and only matter to shops that sell services. */
const splitOf = ({ sellingTotal, servicesTotal, discountTotal }) =>
  servicesTotal > 0
    ? [
        ['From goods', formatMoney(money(sellingTotal + discountTotal - servicesTotal))],
        ['From services', formatMoney(servicesTotal)],
        ['Discounts given', discountTotal > 0 && formatMoney(-discountTotal)],
      ]
    : [];

export default function Reports() {
  const period = usePeriod();
  const sales = useGet(withParams('/sales/profit/summary', period.range));
  const cash = useGet(withParams('/ledger/profit/summary', period.range));

  return (
    <Page title="Reports" back="/org/menu">
      <PeriodPicker {...period} />
      <section>
        <div className="list-head"><h2>Profit on sales</h2></div>
        <Loaded query={sales} rows={3}>
          {(data) => (
            <Facts
              items={[
                ['Sales', `${formatMoney(data.sellingTotal)} (${formatNumber(data.totalSales)})`],
                ...splitOf(data),
                ['Cost', formatMoney(data.manufacturingTotal)],
                ['Profit', <strong key="profit">{formatMoney(data.profit)}</strong>],
                ['Profit from each Rs 100 sold', data.sellingTotal > 0 && formatMoney(Math.round((data.profit / data.sellingTotal) * 100))],
              ]}
            />
          )}
        </Loaded>
        <p className="hint">Counts sales when they are made, even if not paid yet. Expenses such as rent are not taken off.</p>
      </section>
      <section>
        <div className="list-head"><h2>Cash</h2><Link className="link-btn" to="/org/cashbook">Open cash book</Link></div>
        <Loaded query={cash} rows={3}>
          {(data) => (
            <Facts
              items={[
                ['Money in', formatMoney(data.creditTotal)],
                ['Money out', formatMoney(data.debitTotal)],
                ['Difference', <strong key="difference">{formatMoney(data.profit)}</strong>],
              ]}
            />
          )}
        </Loaded>
        <p className="hint">Counts money when it is received or paid.</p>
      </section>
    </Page>
  );
}
