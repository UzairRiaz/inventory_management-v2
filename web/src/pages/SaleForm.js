import React, { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, ErrorNote, Loaded } from '../components/Feedback';
import { Choice, Field, MethodField, MoneyInput, PickerButton, SelectInput } from '../components/Form';
import { Page, useGoBack } from '../components/Layout';
import { ItemsSheet, lineProblem, LinesEditor, linesForApi, useLines } from '../components/Lines';
import { CustomerPicker } from '../components/Pickers';
import { useGet, useSave } from '../data';
import { isRaw, isService, startingWarehouse, useStock } from '../stock';
import { fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { billNumber, formatMoney, formatNumber, money } from '../utils/format';
import { useRemembered } from '../utils/hooks';

/** Makes or edits a sale. A sale made from a quotation starts with what was quoted. */
function SaleEditor({ stock, sale, quotation, customer: startCustomer }) {
  const { api, user } = useAuth();
  const navigate = useNavigate();
  const madeFrom = quotation ? `/org/quotations/${quotation._id}` : '/org/sales';
  const back = sale ? `/org/sales/${sale._id}` : madeFrom;
  const goBack = useGoBack(back);
  const { busy, error, save } = useSave();
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const [usualWarehouse, rememberWarehouse] = useRemembered(`inventory.warehouse.${user.organizationId}`);
  const { warehouses, byId, items } = stock;

  const [warehouseId, setWarehouseId] = useState(sale?.warehouse?._id || startingWarehouse(stock, usualWarehouse));
  const [customer, setCustomer] = useState(startCustomer);
  const { lines, setQuantity, setPrice, subtotal } = useLines((sale || quotation)?.items);
  const startDiscount = (sale || quotation)?.discount;
  const [discount, setDiscount] = useState(startDiscount ? String(startDiscount) : '');
  const [discounting, setDiscounting] = useState(Boolean(startDiscount));
  const [payment, setPayment] = useState(sale?.paymentType === 'credit' ? 'later' : 'full');
  const [method, setMethod] = useState(() =>
    // Sales from older versions do not say how they were paid, so nothing is assumed.
    sale?.paymentType === 'cash' ? sale.payments.find((row) => !row.fromAdvance)?.method || '' : 'cash'
  );
  const [paidNow, setPaidNow] = useState('');
  const startDate = toDateTimeInput(sale?.soldAt);
  const [soldAt, setSoldAt] = useState(startDate);
  const [open, setOpen] = useState(null);

  const onSale = useMemo(() => new Map((sale?.items || []).map((line) => [line.item?._id, line.quantity])), [sale]);
  // It can hold a service that was deleted since, so its own lines count too.
  const services = useMemo(
    () => new Set([...items, ...((sale || quotation)?.items || []).map((line) => line.item)].filter(isService).map((item) => item._id)),
    [items, sale, quotation]
  );
  const availableOf = (itemId) =>
    services.has(itemId) ? Infinity : (byId.get(itemId)?.places[warehouseId] || 0) + (onSale.get(itemId) || 0);
  const elsewhereOf = (itemId) => {
    const places = byId.get(itemId)?.places || {};
    const other = warehouses.find((row) => row._id !== warehouseId && places[row._id] > 0);
    return other ? ` · ${formatNumber(places[other._id])} in ${other.name}` : '';
  };
  const stockText = (item) => {
    if (isService(item)) return 'Service';
    const available = availableOf(item._id);
    return available > 0 ? `${formatNumber(available)} in stock` : `None here${elsewhereOf(item._id)}`;
  };
  const stockLeft = ({ itemId }) => `Only ${formatNumber(availableOf(itemId))} in stock${elsewhereOf(itemId)}`;

  const hasGoods = lines.some((line) => !services.has(line.itemId));
  /** Goods leave from the warehouse the sale already has, or else from the one chosen here. */
  const choosesWarehouse = !sale?.warehouse;

  const total = money(subtotal - Number(discount || 0));
  const advance = customer?.total < 0 ? -customer.total : 0;
  const alreadyPaid = sale?.paymentType === 'credit' ? Number(sale.amountPaid || 0) : 0;
  const needsAccount = payment !== 'full' && customer?.walkIn;
  /** What is left after the money paid now, before any advance. */
  const dueNow = money(Math.max(0, total - (payment === 'part' ? Number(paidNow || 0) : 0)));
  const customerDetail = () => {
    if (customer?.walkIn) return 'Not saved as a customer';
    if (customer?.total > 0) return `Already owes ${formatMoney(customer.total)}`;
    return advance > 0 && `Has an advance of ${formatMoney(advance)}`;
  };

  const problem = () => {
    if (!customer) return 'Choose a customer, or Walk-in';
    if (lines.length === 0) return 'Add at least one item';
    for (const line of lines) {
      if (lineProblem(line)) return lineProblem(line);
      if (Number(line.quantity) > availableOf(line.itemId)) return `Only ${formatNumber(availableOf(line.itemId))} of ${line.name} in stock`;
    }
    if (total < 0) return 'The discount is more than the bill';
    if (needsAccount) return 'Choose or add a saved customer to sell on credit';
    if (payment === 'part' && !(Number(paidNow) > 0)) return 'Enter the amount paid now';
    if (payment === 'part' && Number(paidNow) >= total) return 'That covers the whole sale. Choose Paid in full.';
    return '';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return undefined;

    const payload = {
      ...(customer.customerId ? { customerId: customer.customerId } : { customerName: customer.name }),
      paymentType: payment === 'full' ? 'cash' : 'credit',
      ...(payment === 'part' && { amountPaid: Number(paidNow) }),
      ...(payment !== 'later' && method && { method }),
      discount: Number(discount || 0),
      items: linesForApi(lines),
      ...(quotation && { quotationId: quotation._id }),
      ...(hasGoods && choosesWarehouse && { warehouseId }),
      ...(soldAt && soldAt !== startDate && { soldAt: fromDateTimeInput(soldAt) }),
    };
    const saved = await save(
      payload,
      (body) => (sale ? api.put(`/sales/${sale._id}`, body) : api.post('/sales', body)),
      (result) => (sale ? 'Sale updated' : `Sale saved: ${formatMoney(result.sellingTotal)}`)
    );
    if (!saved) return undefined;
    if (hasGoods && !sale) rememberWarehouse(warehouseId);
    // The form must not come back when Back is pressed.
    if (sale) goBack();
    else navigate(`/org/sales/${saved._id}`, { replace: true });
    return undefined;
  };

  if (!sale && warehouses.length === 0 && services.size === 0) {
    return (
      <Page title="New sale" back="/org/sales">
        <Empty title="Nothing to sell yet">Add a service, or add a warehouse to keep goods in.</Empty>
      </Page>
    );
  }

  return (
    <Page
      title={sale ? 'Edit sale' : 'New sale'}
      back={back}
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total"><span>Total</span><strong>{formatMoney(total)}</strong></div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Save sale'}</button>
        </>
      }
    >
      <div className="form">
        {quotation ? <p className="hint">From quotation {billNumber(quotation)}. Choose the payment, then save.</p> : null}
        <Field label="Customer">
          <PickerButton
            value={customer?.name}
            placeholder="Choose customer or Walk-in"
            detail={customerDetail()}
            onClick={() => setOpen('customer')}
          />
        </Field>

        {warehouses.length > 1 && choosesWarehouse ? (
          <Field label="Sell from" hint={lines.length > 0 && !hasGoods ? 'Only used for goods' : undefined}>
            <SelectInput value={warehouseId} onChange={setWarehouseId} options={warehouses.map((row) => ({ value: row._id, label: row.name }))} />
          </Field>
        ) : null}

        <LinesEditor
          lines={lines}
          setQuantity={setQuantity}
          setPrice={setPrice}
          limitOf={availableOf}
          warningOf={(line) => Number(line.quantity) > availableOf(line.itemId) && stockLeft(line)}
          onAdd={() => setOpen('items')}
        />

        {discounting ? (
          <Field label="Discount" hint={`Items ${formatMoney(subtotal)}`}><MoneyInput value={discount} onChange={setDiscount} /></Field>
        ) : lines.length > 0 ? (
          <button type="button" className="link-btn" onClick={() => setDiscounting(true)}>Give a discount?</button>
        ) : null}

        <div className="field">
          <div className="field-label">Payment</div>
          <Choice
            label="Payment"
            value={payment}
            onChange={setPayment}
            options={
              sale
                ? [{ value: 'full', label: 'Paid in full' }, { value: 'later', label: 'On credit' }]
                : [{ value: 'full', label: 'Paid in full' }, { value: 'part', label: 'Part paid' }, { value: 'later', label: 'Pay later' }]
            }
          />
          {needsAccount ? (
            <p className="note">A walk-in sale must be paid in full. <button type="button" className="link-btn" onClick={() => setOpen('customer')}>Choose a customer</button></p>
          ) : null}
          {advance > 0 ? (
            <p className="hint">
              {payment === 'full'
                ? `${customer.name} has an advance of ${formatMoney(advance)}. Choose Pay later to use it.`
                : `${formatMoney(Math.min(advance, dueNow))} is taken from the advance of ${formatMoney(advance)}.`}
            </p>
          ) : null}
          {alreadyPaid > 0 && payment === 'later' ? <p className="hint">{formatMoney(alreadyPaid)} already paid.</p> : null}
        </div>
        {payment === 'part' ? (
          <Field label="Paid now" hint={Number(paidNow) > 0 && dueNow > 0 ? `${formatMoney(Math.max(0, dueNow - advance))} stays due` : undefined}>
            <MoneyInput value={paidNow} onChange={setPaidNow} />
          </Field>
        ) : null}
        {payment !== 'later' ? <MethodField value={method} onChange={setMethod} /> : null}

        {open === 'date' || soldAt ? (
          <Field label="Sale date">
            <input className="input" type="datetime-local" value={soldAt} max={toDateTimeInput(new Date())} onChange={(event) => setSoldAt(event.target.value)} />
          </Field>
        ) : (
          <button type="button" className="link-btn" onClick={() => { setSoldAt(toDateTimeInput(new Date())); }}>Sold on another day?</button>
        )}
      </div>

      {open === 'customer' ? <CustomerPicker allowWalkIn onPick={setCustomer} onClose={() => setOpen(null)} /> : null}
      {open === 'items' ? (
        <ItemsSheet
          items={items.filter((item) => !isRaw(item))}
          lines={lines}
          limitOf={availableOf}
          stockText={stockText}
          onQuantity={setQuantity}
          total={subtotal}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </Page>
  );
}

const waiting = (title, back, query) => <Page title={title} back={back}><Loaded query={query}>{() => null}</Loaded></Page>;

export function NewSale() {
  const [params] = useSearchParams();
  const quotationId = params.get('quotation');
  const stock = useStock();
  const quotation = useGet(quotationId ? `/quotations/${quotationId}` : null);
  const customerId = quotation.data?.customer?._id || params.get('customer');
  const balances = useGet(customerId ? '/customers/balances' : null);
  if (!stock.data) return waiting('New sale', '/org/sales', stock);
  // The form starts once, so it must not start with a quotation from before the last edit.
  if (quotationId && !(quotation.data && quotation.isFetchedAfterMount)) return waiting('New sale', '/org/quotations', quotation);
  if (customerId && !balances.data) return waiting('New sale', '/org/sales', balances);

  const saved = balances.data?.find((row) => row.customerId === customerId);
  const quoted = quotation.data && !customerId ? { name: quotation.data.customerName, walkIn: true } : null;
  return <SaleEditor stock={stock.data} quotation={quotation.data} customer={saved || quoted} />;
}

export function EditSale() {
  const { id } = useParams();
  const back = `/org/sales/${id}`;
  const stock = useStock();
  const sale = useGet(`/sales/${id}`);
  if (!stock.data) return waiting('Edit sale', back, stock);
  if (!sale.data) return waiting('Edit sale', back, sale);
  const { customer, customerName } = sale.data;
  return (
    <SaleEditor
      stock={stock.data}
      sale={sale.data}
      customer={customer ? { customerId: customer._id, name: customer.name } : { name: customerName, walkIn: sale.data.paymentType === 'cash' }}
    />
  );
}
