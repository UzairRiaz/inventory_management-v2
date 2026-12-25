import React, { useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth/AuthContext';
import { ErrorBanner, formatMoney, Screen, Section } from '../../components/ui';
import { dayRange } from '../../utils/dates';

export default function Profit() {
  const { token } = useAuth();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');

  const loadProfit = async () => {
    try {
      const range = dayRange(from, to);
      const data = await api.getSalesProfit(token, range.from, range.to);
      setSummary(data);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <Screen>
      <Section title="Profit Calculation (Date Range)" icon="PRO">
        <label className="field-label">From Date</label>
        <input className="input" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        <label className="field-label">To Date</label>
        <input className="input" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        <ErrorBanner message={error} />
        <div className="actions-row">
          <button className="btn warning" onClick={loadProfit}>Calculate Profit</button>
        </div>
        {summary ? (
          <div className="summary-box">
            <div className="summary-text">Manufacturing Total: {formatMoney(summary.manufacturingTotal)}</div>
            <div className="summary-text">Selling Total: {formatMoney(summary.sellingTotal)}</div>
            <div className="summary-text">Profit: {formatMoney(summary.profit)}</div>
            <div className="summary-text">Total Sales: {summary.totalSales}</div>
          </div>
        ) : null}
      </Section>
    </Screen>
  );
}
