import React, { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, ErrorNote, Loaded } from '../components/Feedback';
import { Field, MoneyInput, PickerButton } from '../components/Form';
import { Page, useGoBack } from '../components/Layout';
import { ItemsSheet, lineProblem, LinesEditor, linesForApi, useLines } from '../components/Lines';
import { CustomerPicker } from '../components/Pickers';
import { useGet, useSave } from '../data';
import { isRaw, isService, useStock } from '../stock';
import { toDateInput } from '../utils/dates';
import { formatMoney, formatNumber, money } from '../utils/format';

function stockText(item) {
  if (isService(item)) return 'Service';
  return item.quantity > 0 ? `${formatNumber(item.quantity)} in stock` : 'Not in stock';
}

/** Makes or edits a quotation. Stock is only shown, because nothing leaves it until there is a sale. */
function QuotationEditor({ stock, quotation }) {
  const { api } = useAuth();
  const navigate = useNavigate();
  const back = quotation ? `/org/quotations/${quotation._id}` : '/org/quotations';
  const goBack = useGoBack(back);
  const { busy, error, save } = useSave();
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const [customer, setCustomer] = useState(
    quotation ? { customerId: quotation.customer?._id, name: quotation.customer?.name || quotation.customerName } : null
  );
  const { lines, setQuantity, setPrice, subtotal } = useLines(quotation?.items);
  const [discount, setDiscount] = useState(quotation?.discount ? String(quotation.discount) : '');
  const [discounting, setDiscounting] = useState(Boolean(quotation?.discount));
  const startDate = toDateInput(quotation?.validUntil);
  const [validUntil, setValidUntil] = useState(startDate);
  const [open, setOpen] = useState(null);

  const items = stock.items.filter((item) => !isRaw(item));
  const total = money(subtotal - Number(discount || 0));

  const problem = () => {
    if (!customer) return 'Choose a customer, or type a name';
    if (lines.length === 0) return 'Add at least one item';
    const wrong = lines.map(lineProblem).find(Boolean);
    if (wrong) return wrong;
    if (total < 0) return 'The discount is more than the total';
    if (validUntil !== startDate && validUntil && validUntil < toDateInput(new Date())) return 'The last day has already passed';
    return '';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return undefined;
    const saved = await save(
      {
        ...(customer.customerId ? { customerId: customer.customerId } : { customerName: customer.name }),
        items: linesForApi(lines),
        discount: Number(discount || 0),
        validUntil,
      },
      (body) => (quotation ? api.put(`/quotations/${quotation._id}`, body) : api.post('/quotations', body)),
      (result) => (quotation ? 'Quotation updated' : `Quotation saved: ${formatMoney(result.sellingTotal)}`)
    );
    if (!saved) return undefined;
    // The form must not come back when Back is pressed.
    if (quotation) goBack();
    else navigate(`/org/quotations/${saved._id}`, { replace: true });
    return undefined;
  };

  if (!quotation && items.length === 0) {
    return <Page title="New quotation" back={back}><Empty title="Nothing to offer yet">Add an item or a service in Stock first.</Empty></Page>;
  }

  return (
    <Page
      title={quotation ? 'Edit quotation' : 'New quotation'}
      back={back}
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total"><span>Total</span><strong>{formatMoney(total)}</strong></div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Save quotation'}</button>
        </>
      }
    >
      <div className="form">
        <Field label="Customer">
          <PickerButton
            value={customer?.name}
            placeholder="Choose customer or type a name"
            detail={customer && !customer.customerId && 'Not saved as a customer'}
            onClick={() => setOpen('customer')}
          />
        </Field>
        <LinesEditor lines={lines} setQuantity={setQuantity} setPrice={setPrice} onAdd={() => setOpen('items')} />
        {discounting ? (
          <Field label="Discount" hint={`Items ${formatMoney(subtotal)}`}><MoneyInput value={discount} onChange={setDiscount} /></Field>
        ) : lines.length > 0 ? (
          <button type="button" className="link-btn" onClick={() => setDiscounting(true)}>Give a discount?</button>
        ) : null}
        <Field label="Valid until" hint="Optional">
          <input className="input" type="date" value={validUntil} min={toDateInput(new Date())} onChange={(event) => setValidUntil(event.target.value)} />
        </Field>
        <p className="hint">Your stock and money do not change until you make a sale from it.</p>
      </div>

      {open === 'customer' ? <CustomerPicker allowWalkIn paper="quotation" onPick={setCustomer} onClose={() => setOpen(null)} /> : null}
      {open === 'items' ? (
        <ItemsSheet items={items} lines={lines} stockText={stockText} onQuantity={setQuantity} total={subtotal} onClose={() => setOpen(null)} />
      ) : null}
    </Page>
  );
}

const waiting = (title, back, query) => <Page title={title} back={back}><Loaded query={query}>{() => null}</Loaded></Page>;

export function NewQuotation() {
  const stock = useStock();
  if (!stock.data) return waiting('New quotation', '/org/quotations', stock);
  return <QuotationEditor stock={stock.data} />;
}

export function EditQuotation() {
  const { id } = useParams();
  const back = `/org/quotations/${id}`;
  const stock = useStock();
  const quotation = useGet(`/quotations/${id}`);
  if (!stock.data) return waiting('Edit quotation', back, stock);
  // The form starts once, so it must not start with what was saved before the last edit.
  if (!(quotation.data && quotation.isFetchedAfterMount)) return waiting('Edit quotation', back, quotation);
  return <QuotationEditor stock={stock.data} quotation={quotation.data} />;
}
