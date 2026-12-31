import React from 'react';
import { periodRange } from '../utils/dates';
import { useUrlState } from '../utils/hooks';
import { Chips, Field } from './Form';

const OPTIONS = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: '7 days' },
  { value: 'month', label: 'This month' },
  { value: 'year', label: '12 months' },
  { value: 'custom', label: 'Dates' },
];

/** The chosen report period, kept in the address. */
export function usePeriod() {
  const [period, setPeriod] = useUrlState('period', 'month');
  const [from, setFrom] = useUrlState('from');
  const [to, setTo] = useUrlState('to');
  const range = period === 'custom' ? { from, to } : periodRange(period);
  return { period, setPeriod, range, setFrom, setTo };
}

export function PeriodPicker({ period, setPeriod, range, setFrom, setTo }) {
  return (
    <>
      <Chips label="Period" value={period} onChange={setPeriod} options={OPTIONS} />
      {period === 'custom' ? (
        <div className="actions">
          <Field label="From">
            <input className="input" type="date" value={range.from} max={range.to || undefined} onChange={(event) => setFrom(event.target.value)} />
          </Field>
          <Field label="To">
            <input className="input" type="date" value={range.to} min={range.from || undefined} onChange={(event) => setTo(event.target.value)} />
          </Field>
        </div>
      ) : null}
    </>
  );
}
