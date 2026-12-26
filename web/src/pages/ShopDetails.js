import React, { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote, Loaded } from '../components/Feedback';
import { Field, TextInput } from '../components/Form';
import { Page, useGoBack } from '../components/Layout';
import { useGet, useSave } from '../data';

function ShopForm({ shop }) {
  const { api } = useAuth();
  const goBack = useGoBack('/org/menu');
  const { busy, error, save } = useSave();
  const [form, setForm] = useState({ phone: shop.phone, address: shop.address, billNote: shop.billNote });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event) => {
    event.preventDefault();
    if (await save(form, (body) => api.put('/shop', body), 'Shop details saved')) goBack();
  };

  return (
    <form className="form" noValidate onSubmit={submit}>
      <p className="hint">These are printed on every bill, under the name {shop.name}.</p>
      <Field label="Phone"><TextInput value={form.phone} onChange={set('phone')} type="tel" maxLength={60} /></Field>
      <Field label="Address"><TextInput value={form.address} onChange={set('address')} maxLength={200} /></Field>
      <Field label="Note at the end of the bill" hint="Optional">
        <TextInput value={form.billNote} onChange={set('billNote')} maxLength={200} placeholder="e.g. No return without the bill" />
      </Field>
      <ErrorNote message={error} />
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  );
}

export default function ShopDetails() {
  const query = useGet('/shop');
  return (
    <Page title="Shop details" back="/org/menu">
      <Loaded query={query}>{(shop) => <ShopForm shop={shop} />}</Loaded>
    </Page>
  );
}
