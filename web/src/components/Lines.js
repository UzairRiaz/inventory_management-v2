import React, { useState } from 'react';
import { formatMoney, formatNumber, matches, money, plural } from '../utils/format';
import { Empty } from './Feedback';
import { Field, MoneyInput, SearchBox, Stepper } from './Form';
import { Icon } from './Icon';
import { List, Row } from './List';
import { Sheet } from './Sheet';

const lineTotal = (line) => money(Number(line.quantity || 0) * Number(line.price || 0));

/** The items on a sale or quotation while it is being written. `saved` are lines from the API. */
export function useLines(saved = []) {
  const [lines, setLines] = useState(() =>
    saved.map((line) => ({
      itemId: line.item?._id,
      name: line.item?.name,
      quantity: String(line.quantity),
      price: String(line.unitSellingPrice),
    }))
  );
  const setQuantity = (item, quantity) =>
    setLines((current) => {
      // Only the number 0, from the − button, removes a line. Typing 0.5 starts with the text "0".
      if (quantity === 0) return current.filter((line) => line.itemId !== item._id);
      if (current.some((line) => line.itemId === item._id)) {
        return current.map((line) => (line.itemId === item._id ? { ...line, quantity: String(quantity) } : line));
      }
      return [...current, { itemId: item._id, name: item.name, quantity: String(quantity), price: String(item.sellingPrice) }];
    });
  const setPrice = (itemId, price) =>
    setLines((current) => current.map((line) => (line.itemId === itemId ? { ...line, price } : line)));
  const subtotal = money(lines.reduce((sum, line) => sum + lineTotal(line), 0));
  return { lines, setQuantity, setPrice, subtotal };
}

/** What is still missing from a line, or an empty text. */
export function lineProblem(line) {
  if (!(Number(line.quantity) > 0)) return `Enter the quantity of ${line.name}`;
  if (line.price === '') return `Enter the price of ${line.name}`;
  return '';
}

export const linesForApi = (lines) =>
  lines.map((line) => ({ itemId: line.itemId, quantity: Number(line.quantity), unitSellingPrice: Number(line.price) }));

/** The chosen items, with their price and quantity. `limitOf` is how many can be sold, and `warningOf` says why not. */
export function LinesEditor({ lines, setQuantity, setPrice, limitOf = () => undefined, warningOf = () => '', onAdd }) {
  return (
    <List title="Items">
      {lines.map((line) => {
        const warning = warningOf(line);
        return (
          <div className="row-block" key={line.itemId}>
            <div className="row">
              <div className="row-main">
                <div className="row-title">{line.name}</div>
                {warning ? <div className="row-sub warn-text">{warning}</div> : null}
              </div>
              <div className="row-end"><div className="row-amount">{formatMoney(lineTotal(line))}</div></div>
            </div>
            <div className="line-tools">
              <Field label="Price each"><MoneyInput value={line.price} onChange={(price) => setPrice(line.itemId, price)} /></Field>
              <Stepper label={line.name} value={line.quantity} max={limitOf(line.itemId)} onChange={(quantity) => setQuantity({ _id: line.itemId }, quantity)} />
            </div>
          </div>
        );
      })}
      <button type="button" className="row" onClick={onAdd}>
        <span className="row-icon"><Icon name="plus" /></span>
        <span className="row-title">{lines.length > 0 ? 'Add more items' : 'Add items'}</span>
      </button>
    </List>
  );
}

/** Chooses items. `limitOf` is how many can be added (no limit if undefined), and `stockText` describes the stock. */
export function ItemsSheet({ items, lines, limitOf = () => undefined, stockText, onQuantity, total, onClose }) {
  const [search, setSearch] = useState('');
  const quantityOf = (item) => lines.find((line) => line.itemId === item._id)?.quantity;
  const canAdd = (item) => limitOf(item._id) === undefined || limitOf(item._id) > 0;
  const found = items.filter((item) => matches(search.trim(), item.name, item.sku, ...(item.tags || [])));
  // Items that can be sold come first, so nobody scrolls past empty shelves.
  const sorted = [...found.filter(canAdd), ...found.filter((item) => !canAdd(item))];

  return (
    <Sheet
      title="Add items"
      onClose={onClose}
      tall
      footer={
        <>
          <div className="footer-total"><span>{plural(lines.length, 'item')}</span><strong>{formatMoney(total)}</strong></div>
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </>
      }
    >
      <SearchBox value={search} onChange={setSearch} placeholder="Search items" />
      {sorted.length === 0 ? <Empty title="No items found" /> : (
        <List>
          {sorted.map((item) => {
            const quantity = quantityOf(item);
            return (
              <div className="row" key={item._id}>
                <div className="row-main">
                  <div className="row-title">{item.name}</div>
                  <div className="row-sub">{formatMoney(item.sellingPrice)} · {stockText(item)}</div>
                </div>
                {quantity !== undefined ? (
                  <Stepper label={item.name} value={quantity} max={limitOf(item._id)} onChange={(next) => onQuantity(item, next)} />
                ) : canAdd(item) ? (
                  <button type="button" className="btn small" onClick={() => onQuantity(item, 1)} aria-label={`Add ${item.name}`}>Add</button>
                ) : null}
              </div>
            );
          })}
        </List>
      )}
    </Sheet>
  );
}

/** The items of a saved sale or quotation, with its discount. */
export function SavedLines({ record }) {
  const { items, discount, sellingTotal } = record;
  return (
    <List title="Items">
      {items.map((line) => (
        <Row
          key={line.item?._id}
          title={line.item?.name || 'Item'}
          sub={`${formatNumber(line.quantity)} × ${formatMoney(line.unitSellingPrice)}`}
          end={formatMoney(line.lineSellingTotal)}
        />
      ))}
      {discount > 0 ? (
        <>
          <Row title="Discount" sub={`From ${formatMoney(money(sellingTotal + discount))}`} end={`− ${formatMoney(discount)}`} />
          <div className="line-total"><span>Total</span><span>{formatMoney(sellingTotal)}</span></div>
        </>
      ) : null}
    </List>
  );
}
