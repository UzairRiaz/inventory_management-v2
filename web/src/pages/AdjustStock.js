import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote, Loaded } from '../components/Feedback';
import { Choice, Field, MoneyInput, NumberInput, PickerButton, SelectInput, TextInput } from '../components/Form';
import { Page, useGoBack } from '../components/Layout';
import { ItemPicker } from '../components/Pickers';
import { useSave } from '../data';
import { isService, useStock } from '../stock';
import { formatNumber } from '../utils/format';

function AdjustForm({ stock, startItem, title }) {
  const { api, canManage } = useAuth();
  const { items, byId, warehouses } = stock;
  const goBack = useGoBack('/org/stock');
  const { busy, error, save } = useSave();
  // After a first try at saving, the message follows the form until it is right.
  const [checked, setChecked] = useState(false);
  const [itemId, setItemId] = useState(startItem || '');
  const [warehouseId, setWarehouseId] = useState(warehouses.length === 1 ? warehouses[0]._id : '');
  const [type, setType] = useState('IN');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [cost, setCost] = useState('');
  const [choosing, setChoosing] = useState(false);

  const item = byId.get(itemId);
  const current = item?.places[warehouseId] || 0;
  const change = Number(quantity || 0) * (type === 'IN' ? 1 : -1);

  const problem = () => {
    if (!item) return 'Choose an item';
    if (!warehouseId) return 'Choose a warehouse';
    if (!(Number(quantity) > 0)) return 'Enter the quantity';
    if (current + change < 0) return `Only ${formatNumber(current)} in stock`;
    return '';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return undefined;
    const payload = {
      itemId,
      warehouseId,
      type,
      quantity: Number(quantity),
      reason,
      ...(canManage && type === 'IN' && cost !== '' && { manufacturingPrice: Number(cost) }),
    };
    const saved = await save(
      payload,
      (body) => api.post(canManage ? '/stock/adjust' : '/stock/requests', body),
      canManage ? 'Stock updated' : 'Request sent. A manager must approve it.'
    );
    if (saved) goBack();
    return undefined;
  };

  return (
    <Page
      title={title}
      back="/org/stock"
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <button type="button" className="btn primary" onClick={submit} disabled={busy}>
            {busy ? 'Saving…' : canManage ? 'Save' : 'Send request'}
          </button>
        </>
      }
    >
      <div className="form">
        {canManage ? null : <p className="note">Stock changes only after an admin or manager approves.</p>}
        <Field label="Item"><PickerButton value={item?.name} placeholder="Choose item" onClick={() => setChoosing(true)} /></Field>
        <Field label="Warehouse">
          <SelectInput
            value={warehouseId}
            onChange={setWarehouseId}
            placeholder="Choose warehouse"
            options={warehouses.map((row) => ({ value: row._id, label: row.name }))}
          />
        </Field>
        <Choice label="Change" value={type} onChange={setType} options={[{ value: 'IN', label: 'Add stock' }, { value: 'OUT', label: 'Remove stock' }]} />
        <Field
          label="Quantity"
          hint={item && warehouseId ? `${formatNumber(current)} now${change ? `, ${formatNumber(Math.max(0, current + change))} after` : ''}` : undefined}
        >
          <NumberInput className="input big" value={quantity} onChange={setQuantity} placeholder="0" />
        </Field>
        <Field label="Reason" hint="Optional"><TextInput value={reason} onChange={setReason} placeholder={type === 'IN' ? 'e.g. Counted again' : 'e.g. Damaged'} /></Field>
        {canManage && type === 'IN' ? (
          <Field label="New cost price" hint="Leave empty to keep it"><MoneyInput value={cost} onChange={setCost} placeholder={item ? formatNumber(item.manufacturingPrice) : '0'} /></Field>
        ) : null}
      </div>
      {choosing ? <ItemPicker items={items.filter((row) => !isService(row))} onPick={(picked) => setItemId(picked._id)} onClose={() => setChoosing(false)} /> : null}
    </Page>
  );
}

export default function AdjustStock() {
  const { canManage } = useAuth();
  const [params] = useSearchParams();
  const stock = useStock();
  const title = canManage ? 'Adjust stock' : 'Request stock change';
  if (!stock.data) return <Page title={title} back="/org/stock"><Loaded query={stock}>{() => null}</Loaded></Page>;
  return <AdjustForm stock={stock.data} startItem={params.get('item')} title={title} />;
}
