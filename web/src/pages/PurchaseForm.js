import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, ErrorNote, Loaded } from '../components/Feedback';
import { Choice, Field, MethodField, MoneyInput, NumberInput, PickerButton, SelectInput, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { ItemPicker } from '../components/Pickers';
import { useSave } from '../data';
import { isRaw, isService, startingWarehouse, useStock } from '../stock';
import { fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { formatMoney, money, sameText } from '../utils/format';
import { useRemembered } from '../utils/hooks';
import { SupplierPicker } from './Suppliers';

function PurchaseEditor({ stock }) {
  const { api, user } = useAuth();
  const navigate = useNavigate();
  const { busy, error, save } = useSave();
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const [usualWarehouse, rememberWarehouse] = useRemembered(`inventory.purchaseWarehouse.${user.organizationId}`);
  const { items, warehouses } = stock;

  const [category, setCategory] = useState('item');
  const [item, setItem] = useState(null);
  const [rawName, setRawName] = useState('');
  const [supplier, setSupplier] = useState(null);
  const [warehouseId, setWarehouseId] = useState(startingWarehouse(stock, usualWarehouse));
  const [quantity, setQuantity] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [paymentType, setPaymentType] = useState('cash');
  const [method, setMethod] = useState('cash');
  const [note, setNote] = useState('');
  const [purchasedAt, setPurchasedAt] = useState('');
  const [open, setOpen] = useState(null);

  const buyingRaw = category === 'raw_material';
  const total = money(Number(quantity || 0) * Number(unitPrice || 0));
  const rawMaterials = items.filter(isRaw);

  const chooseItem = (picked) => {
    setItem(picked);
    setUnitPrice(picked.manufacturingPrice ? String(picked.manufacturingPrice) : '');
  };

  const problem = () => {
    if (!buyingRaw && !item) return 'Choose an item';
    if (buyingRaw && !rawName.trim()) return 'Enter the raw material name';
    if (buyingRaw && !supplier?.vendorId) return 'Choose a supplier for raw materials';
    if (!(Number(quantity) > 0)) return 'Enter the quantity';
    if (unitPrice === '') return 'Enter the price';
    if (paymentType === 'credit' && !supplier) return 'Choose who you will pay later';
    return '';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return undefined;
    const saved = await save(
      {
        purchaseCategory: category,
        ...(buyingRaw ? { rawMaterialName: rawName.trim() } : { itemId: item._id }),
        ...(supplier?.vendorId ? { vendorId: supplier.vendorId } : { supplier: supplier?.name }),
        warehouseId,
        quantity: Number(quantity),
        unitPrice: Number(unitPrice),
        paymentType,
        ...(paymentType === 'cash' && { method }),
        note,
        ...(purchasedAt && { purchasedAt: fromDateTimeInput(purchasedAt) }),
      },
      (body) => api.post('/purchases', body),
      'Purchase saved. Stock is updated.'
    );
    if (saved) {
      rememberWarehouse(warehouseId);
      navigate(`/org/purchases/${saved._id}`, { replace: true });
    }
    return undefined;
  };

  if (warehouses.length === 0) {
    return <Page title="New purchase" back="/org/purchases"><Empty title="Add a warehouse first">Purchases are added to a warehouse.</Empty></Page>;
  }

  return (
    <Page
      title="New purchase"
      back="/org/purchases"
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total"><span>Total</span><strong>{formatMoney(total)}</strong></div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Save purchase'}</button>
        </>
      }
    >
      <div className="form">
        <Choice
          label="What are you buying?"
          value={category}
          onChange={setCategory}
          options={[{ value: 'item', label: 'Item for sale' }, { value: 'raw_material', label: 'Raw material' }]}
        />
        {buyingRaw ? (
          <Field label="Raw material" hint="A new name adds it">
            <TextInput
              value={rawName}
              onChange={(name) => {
                setRawName(name);
                const known = rawMaterials.find((row) => sameText(row.name, name));
                if (known && !unitPrice) setUnitPrice(String(known.manufacturingPrice || ''));
              }}
              list="raw-materials"
              autoComplete="off"
            />
          </Field>
        ) : (
          <Field label="Item"><PickerButton value={item?.name} placeholder="Choose item" onClick={() => setOpen('item')} /></Field>
        )}
        <datalist id="raw-materials">{rawMaterials.map((row) => <option key={row._id} value={row.name} />)}</datalist>

        <Field label="Supplier" hint={buyingRaw || paymentType === 'credit' ? undefined : 'Optional'}>
          <PickerButton
            value={supplier?.name}
            placeholder="Choose supplier"
            detail={(supplier?.owed > 0 && `You already owe ${formatMoney(supplier.owed)}`) || (supplier?.owed < 0 && `You have an advance of ${formatMoney(-supplier.owed)}`)}
            onClick={() => setOpen('supplier')}
          />
        </Field>
        {warehouses.length > 1 ? (
          <Field label="Add to">
            <SelectInput value={warehouseId} onChange={setWarehouseId} options={warehouses.map((row) => ({ value: row._id, label: row.name }))} />
          </Field>
        ) : null}
        <div className="actions">
          <Field label="Quantity"><NumberInput value={quantity} onChange={setQuantity} placeholder="0" /></Field>
          <Field label="Price each"><MoneyInput value={unitPrice} onChange={setUnitPrice} /></Field>
        </div>
        <div className="field">
          <div className="field-label">Payment</div>
          <Choice
            label="Payment"
            value={paymentType}
            onChange={setPaymentType}
            options={[{ value: 'cash', label: 'Paid in full' }, { value: 'credit', label: 'Pay later' }]}
          />
        </div>
        {paymentType === 'cash' ? <MethodField value={method} onChange={setMethod} /> : null}
        <Field label="Note" hint="Optional"><TextInput value={note} onChange={setNote} placeholder="e.g. Bill number" /></Field>
        {purchasedAt ? (
          <Field label="Purchase date">
            <input className="input" type="datetime-local" value={purchasedAt} max={toDateTimeInput(new Date())} onChange={(event) => setPurchasedAt(event.target.value)} />
          </Field>
        ) : (
          <button type="button" className="link-btn" onClick={() => setPurchasedAt(toDateTimeInput(new Date()))}>Bought on another day?</button>
        )}
      </div>
      {open === 'item' ? (
        <ItemPicker items={items.filter((row) => !isRaw(row) && !isService(row))} onPick={chooseItem} onClose={() => setOpen(null)} />
      ) : null}
      {open === 'supplier' ? <SupplierPicker savedOnly={buyingRaw} onPick={setSupplier} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}

export default function NewPurchase() {
  const stock = useStock();
  if (!stock.data) return <Page title="New purchase" back="/org/purchases"><Loaded query={stock}>{() => null}</Loaded></Page>;
  return <PurchaseEditor stock={stock.data} />;
}
