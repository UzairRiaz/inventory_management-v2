import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { chartDate } from '../utils/dates';
import { formatMoney, formatNumber } from '../utils/format';

const PLOT_HEIGHT = 150;
/** Room above the highest amount, and below for the dates. */
const TOP = 8;
const BOTTOM = 24;
/** How far from a bar a tap still counts for it. */
const FINGER = 14;
/** About how wide a text of the axis is. */
const textWidth = (texts) => 7 * Math.max(...texts.map((text) => text.length));

/** The width an element has on the screen, so that text in a chart is never stretched. */
function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const measure = () => setWidth(ref.current.clientWidth);
    measure();
    if (!window.ResizeObserver) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** Round amounts for the axis, about four of them, always with zero. */
function axisTicks(min, max) {
  const rough = (max - min) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((size) => size * power).find((size) => size >= rough);
  const ticks = [];
  for (let count = Math.floor(min / step); count <= Math.ceil(max / step); count += 1) ticks.push(count * step);
  return ticks;
}

/** 7,500 as it is, but 20K and 1.5M on an axis with bigger amounts. */
function axisAmount(value, biggest) {
  const size = Math.abs(value);
  const text =
    (biggest < 10000 && formatNumber(size)) ||
    (size >= 1000000 && `${formatNumber(size / 1000000)}M`) ||
    (size > 0 && `${formatNumber(size / 1000)}K`) ||
    '0';
  return `${value < 0 ? '−' : ''}${text}`;
}

/** A bar that starts flat on the zero line and is rounded at its end, above or below. */
function barPath(x, width, zero, end) {
  const radius = Math.min(4, width / 2, Math.abs(zero - end));
  const inner = end < zero ? end + radius : end - radius;
  return `M${x},${zero}V${inner}Q${x},${end} ${x + radius},${end}H${x + width - radius}Q${x + width},${end} ${x + width},${inner}V${zero}Z`;
}

function ChartTable({ title, rows, unit, series }) {
  return (
    <div className="chart-table">
      <table aria-label={title}>
        <thead><tr><th scope="col">Date</th>{series.map(({ key, label }) => <th key={key} scope="col">{label}</th>)}</tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.date}>
              <th scope="row">{chartDate(row.date, unit)}</th>
              {series.map(({ key }) => <td key={key}>{formatMoney(row[key])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Two amounts side by side for each day, month or year. Tapping, pointing or the arrow keys
 * choose one, and the line above shows its amounts instead of the totals.
 * `series` is [{ key, label, color }], and `rows` have a `date` and an amount for each key.
 */
export function ColumnChart({ title, rows, unit, series }) {
  const [box, width] = useWidth();
  const [picked, setPicked] = useState(null);
  const [pointed, setPointed] = useState(null);
  const [asTable, setAsTable] = useState(false);

  const chosen = rows[pointed ?? picked];
  const amountOf = (key) => (chosen ? chosen[key] : rows.reduce((sum, row) => sum + row[key], 0));
  const summary = series.map(({ key, label }) => `${label} ${formatMoney(amountOf(key))}`).join(', ');

  const amounts = rows.flatMap((row) => series.map(({ key }) => row[key]));
  const ticks = axisTicks(Math.min(0, ...amounts), Math.max(0, ...amounts));
  const [lowest, highest] = [ticks[0], ticks[ticks.length - 1]];
  const yOf = (value) => TOP + ((highest - value) / (highest - lowest)) * PLOT_HEIGHT;

  const tickLabels = ticks.map((tick) => axisAmount(tick, Math.max(highest, -lowest)));
  const left = textWidth(tickLabels) + 13;
  const labels = rows.map((row) => chartDate(row.date, unit, rows.length));
  const labelWidth = textWidth(labels) + 8;
  const right = Math.max(4, labelWidth / 2 - (width - left) / rows.length / 2);
  const band = Math.max(1, (width - left - right) / rows.length);
  // A month of days on a phone leaves little room, so its bars stand closer together.
  const [share, gap] = band < 14 ? [0.86, 1] : [0.7, 2];
  const barWidth = Math.max(1.5, Math.min(24, (band * share - gap) / 2));
  const groupWidth = barWidth * 2 + gap;
  const labelEvery = Math.ceil(labelWidth / band);

  /** What was tapped. A day can be narrower than a finger, so bars close by go before empty days. */
  const indexAt = (event) => {
    const x = event.clientX - box.current.getBoundingClientRect().left - left;
    const distanceTo = (index) => Math.abs(x - (index + 0.5) * band);
    const nearest = rows
      .map((row, index) => index)
      .filter((index) => series.some(({ key }) => rows[index][key] !== 0))
      .reduce((best, index) => (best === null || distanceTo(index) < distanceTo(best) ? index : best), null);
    if (nearest !== null && distanceTo(nearest) <= FINGER) return nearest;
    return Math.max(0, Math.min(rows.length - 1, Math.floor(x / band)));
  };
  const onKeyDown = (event) => {
    const last = rows.length - 1;
    const next = {
      ArrowLeft: picked === null ? last : Math.max(0, picked - 1),
      ArrowRight: picked === null ? 0 : Math.min(last, picked + 1),
      Home: 0,
      End: last,
      Escape: null,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setPicked(next);
  };

  return (
    <div className="chart">
      <p className="chart-date">{chosen ? chartDate(chosen.date, unit, 0) : `Whole period. Tap a ${unit} to see it.`}</p>
      <div className="chart-key">
        {series.map(({ key, label, color }) => (
          <div key={key}><span><i style={{ background: color }} />{label}</span><strong>{formatMoney(amountOf(key))}</strong></div>
        ))}
      </div>
      <div
        ref={box}
        className="chart-plot"
        style={{ height: TOP + PLOT_HEIGHT + BOTTOM }}
        role="slider"
        tabIndex={0}
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={rows.length - 1}
        aria-valuenow={picked ?? 0}
        aria-valuetext={`${chosen ? chartDate(chosen.date, unit, 0) : 'Whole period'}: ${summary}`}
        onKeyDown={onKeyDown}
        onClick={(event) => {
          const index = indexAt(event);
          setPicked(index === picked ? null : index);
        }}
        onPointerMove={(event) => event.pointerType === 'mouse' && setPointed(indexAt(event))}
        onPointerLeave={() => setPointed(null)}
      >
        {width > 0 ? (
          <svg width={width} height={TOP + PLOT_HEIGHT + BOTTOM} aria-hidden="true">
            {chosen ? <rect className="chart-chosen" x={left + rows.indexOf(chosen) * band} y={TOP} width={band} height={PLOT_HEIGHT} /> : null}
            {ticks.map((tick, index) => (
              <g key={tick}>
                <line className={tick === 0 ? 'chart-zero' : 'chart-line'} x1={left} x2={width} y1={yOf(tick)} y2={yOf(tick)} />
                <text x={left - 8} y={yOf(tick) + 4} textAnchor="end">{tickLabels[index]}</text>
              </g>
            ))}
            {rows.map((row, index) => {
              const start = left + index * band + (band - groupWidth) / 2;
              return (
                <g key={row.date}>
                  {series.map(({ key, color }, place) =>
                    row[key] ? <path key={key} fill={color} d={barPath(start + place * (barWidth + gap), barWidth, yOf(0), yOf(row[key]))} /> : null
                  )}
                  {(rows.length - 1 - index) % labelEvery === 0 ? (
                    <text x={left + (index + 0.5) * band} y={TOP + PLOT_HEIGHT + 17} textAnchor="middle">{labels[index]}</text>
                  ) : null}
                </g>
              );
            })}
          </svg>
        ) : null}
      </div>
      <button type="button" className="link-btn" aria-expanded={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? 'Hide table' : 'Show as table'}</button>
      {asTable ? <ChartTable title={title} rows={rows} unit={unit} series={series} /> : null}
    </div>
  );
}

/** Amounts of one kind compared with each other. Rows are { label, amount, to }. */
export function BarList({ rows, color }) {
  const biggest = Math.max(...rows.map((row) => row.amount));
  return (
    <div className="list">
      {rows.map(({ label, amount, to }) => {
        const content = (
          <>
            <span>{label}</span>
            <strong>{formatMoney(amount)}</strong>
            <i style={{ width: `${(amount / biggest) * 100}%`, background: color }} />
          </>
        );
        return to ? <Link key={label} className="bar-row" to={to}>{content}</Link> : <div key={label} className="bar-row">{content}</div>;
      })}
    </div>
  );
}
