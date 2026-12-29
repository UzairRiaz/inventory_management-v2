import React from 'react';
import { Link } from 'react-router-dom';
import { dayLabel, toDateInput } from '../utils/dates';
import { formatMoney } from '../utils/format';
import { Icon } from './Icon';

export function Badge({ tone, children }) {
  return <span className={`badge ${tone || ''}`}>{children}</span>;
}

/** One line of a list: what it is on the left, how much on the right. */
export function Row({ to, onClick, title, sub, end, endSub, leading }) {
  const content = (
    <>
      {leading}
      <div className="row-main">
        <div className="row-title">{title}</div>
        {sub ? <div className="row-sub">{sub}</div> : null}
      </div>
      {end !== undefined || endSub ? (
        <div className="row-end">
          {end !== undefined ? <div className="row-amount">{end}</div> : null}
          {endSub ? <div className="row-sub">{endSub}</div> : null}
        </div>
      ) : null}
      {to || onClick ? <span className="row-arrow"><Icon name="next" size={16} /></span> : null}
    </>
  );
  if (to) return <Link className="row" to={to}>{content}</Link>;
  if (onClick) return <button type="button" className="row" onClick={onClick}>{content}</button>;
  return <div className="row">{content}</div>;
}

/** The right side of a customer's row: what they owe, or what they paid in advance. */
export function balanceEnd(total, settled) {
  if (total > 0) return { end: formatMoney(total), endSub: 'owes' };
  if (total < 0) return { end: formatMoney(-total), endSub: <span className="good-text">advance</span> };
  return { endSub: settled };
}

export function List({ title, action, children }) {
  return (
    <section>
      {title || action ? <div className="list-head">{title ? <h2>{title}</h2> : <span />}{action}</div> : null}
      <div className="list">{children}</div>
    </section>
  );
}

/** A list split by day, newest first. */
export function DayList({ rows, dateOf, children }) {
  const days = [];
  for (const row of rows) {
    const day = toDateInput(dateOf(row));
    if (days[days.length - 1]?.day !== day) days.push({ day, rows: [] });
    days[days.length - 1].rows.push(row);
  }
  return days.map(({ day, rows: dayRows }) => (
    <List key={day} title={dayLabel(dateOf(dayRows[0]))}>{dayRows.map(children)}</List>
  ));
}

/** Label and value pairs. Empty values are left out. */
export function Facts({ items }) {
  const known = items.filter(([, value]) => value !== undefined && value !== null && value !== '' && value !== false);
  if (known.length === 0) return null;
  return (
    <dl className="facts">
      {known.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}
