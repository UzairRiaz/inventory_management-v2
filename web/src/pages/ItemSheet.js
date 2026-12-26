import React, { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { Choice, Field, MoneyInput, NumberInput, TextInput } from '../components/Form';
import { FormSheet } from '../components/Sheet';
import { useSave } from '../data';

const text = (value) => (value === undefined || value === null ? '' : String(value));

/** Adds or edits an item. */
export default function ItemSheet({ item, onClose, onSaved }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [form, setForm] = useState({
    name: text(item?.name),
    itemType: item?.itemType || 'finished_good',
    sellingPrice: text(item?.sellingPrice),
    manufacturingPrice: text(item?.manufacturingPrice),
    reorderLevel: text(item?.reorderLevel),
    sku: text(item?.sku),
    tags: (item?.tags || []).join(', '),
  });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const isRaw = form.itemType === 'raw_material';

  const submit = async () => {
    if (!form.name.trim()) return setError('Enter the item name');
    if (!isRaw && !(Number(form.sellingPrice) > 0)) return setError('Enter the selling price');
    const payload = {
      ...form,
      sellingPrice: Number(form.sellingPrice || 0),
      manufacturingPrice: Number(form.manufacturingPrice || 0),
    };
    const saved = await save(
      payload,
      (body) => (item ? api.put(`/items/${item._id}`, body) : api.post('/items', body)),
      item ? 'Item updated' : 'Item added'
    );
    if (saved) {
      onClose();
      onSaved?.(saved);
    }
    return undefined;
  };

  return (
    <FormSheet title={item ? 'Edit item' : 'New item'} onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Field label="Name"><TextInput value={form.name} onChange={set('name')} autoComplete="off" /></Field>
      <Choice
        label="Kind of item"
        value={form.itemType}
        onChange={set('itemType')}
        options={[{ value: 'finished_good', label: 'For sale' }, { value: 'raw_material', label: 'Raw material' }]}
      />
      {isRaw ? null : <Field label="Selling price"><MoneyInput value={form.sellingPrice} onChange={set('sellingPrice')} /></Field>}
      <Field label="Cost price" hint="Hidden from staff"><MoneyInput value={form.manufacturingPrice} onChange={set('manufacturingPrice')} /></Field>
      <Field label="Warn when stock falls to" hint="Optional"><NumberInput value={form.reorderLevel} onChange={set('reorderLevel')} /></Field>
      <Field label="Code (SKU)" hint="Optional"><TextInput value={form.sku} onChange={set('sku')} autoComplete="off" /></Field>
      <Field label="Tags" hint="Separate with commas"><TextInput value={form.tags} onChange={set('tags')} autoComplete="off" /></Field>
    </FormSheet>
  );
}
