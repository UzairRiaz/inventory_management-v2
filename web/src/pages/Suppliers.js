import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { withParams } from '../api';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Field, SearchBox, TextInput } from '../components/Form';
import { Icon } from '../components/Icon';
import { Page, useGoBack } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { DeleteSheet, FormSheet, Sheet } from '../components/Sheet';
import { useGet, usePages, useSave } from '../data';
import { formatDate } from '../utils/dates';
import { formatMoney, matches, plural, sameText } from '../utils/format';
import { useUrlState } from '../utils/hooks';
import { PurchaseRow } from './Purchases';

function SupplierSheet({ supplier, name = '', onClose, onSaved }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [form, setForm] = useState({
    name: supplier?.name || name,
    phone: supplier?.phone || '',
    address: supplier?.address || '',
    email: supplier?.email || '',
  });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    if (!form.name.trim()) return setError('Enter the supplier name');
    const saved = await save(
      form,
      (body) => (supplier ? api.put(`/vendors/${supplier.vendorId}`, body) : api.post('/vendors', body)),
      supplier ? 'Supplier updated' : 'Supplier added'
    );
    if (saved) {
      onClose();
      onSaved?.({ vendorId: saved._id, name: saved.name });
    }
    return undefined;
  };
  return (
    <FormSheet title={supplier ? 'Edit supplier' : 'New supplier'} onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Field label="Name"><TextInput value={form.name} onChange={set('name')} autoComplete="off" /></Field>
      <Field label="Phone"><TextInput value={form.phone} onChange={set('phone')} type="tel" autoComplete="off" /></Field>
      <Field label="Address"><TextInput value={form.address} onChange={set('address')} autoComplete="off" /></Field>
      <Field label="Email"><TextInput value={form.email} onChange={set('email')} type="email" autoComplete="off" /></Field>
    </FormSheet>
  );
}

/** Chooses a supplier. Raw materials need a saved one. */
export function SupplierPicker({ savedOnly, onPick, onClose }) {
  const query = useGet('/purchases/suppliers');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const typed = search.trim();
  const pick = (supplier) => {
    onPick(supplier);
    onClose();
  };
  return (
    <Sheet title="Choose supplier" onClose={onClose} tall>
      <SearchBox value={search} onChange={setSearch} placeholder="Search or type a new name" />
      <Loaded query={query}>
        {(suppliers) => {
          const usable = suppliers.filter((row) => row.vendorId || (row.supplier && !savedOnly));
          const found = usable.filter((row) => matches(typed, row.name, row.phone));
          const known = usable.some((row) => sameText(row.name, typed));
          return (
            <List>
              {!known ? (
                <Row
                  title={typed ? `Add “${typed}” as a supplier` : 'Add a new supplier'}
                  leading={<span className="row-icon"><Icon name="plus" /></span>}
                  onClick={() => setAdding(true)}
                />
              ) : null}
              {found.map((row) => (
                <Row
                  key={row.vendorId || row.name}
                  title={row.name}
                  sub={row.phone}
                  end={row.owed > 0 ? formatMoney(row.owed) : undefined}
                  endSub={row.owed > 0 ? 'you owe' : undefined}
                  onClick={() => pick(row)}
                />
              ))}
            </List>
          );
        }}
      </Loaded>
      {adding ? <SupplierSheet name={typed} onClose={() => setAdding(false)} onSaved={pick} /> : null}
    </Sheet>
  );
}

export default function Suppliers() {
  const [search, setSearch] = useUrlState('q');
  const [adding, setAdding] = useState(false);
  const query = useGet('/purchases/suppliers');
  return (
    <Page title="Suppliers" back="/org/menu" action={<button type="button" className="btn small" onClick={() => setAdding(true)}>Add supplier</button>}>
      <SearchBox value={search} onChange={setSearch} placeholder="Search suppliers" />
      <Loaded query={query}>
        {(suppliers) => {
          const rows = suppliers.filter((row) => matches(search.trim(), row.name, row.phone)).sort((a, b) => b.owed - a.owed);
          if (rows.length === 0) return <Empty title={search ? 'No suppliers match' : 'No suppliers yet'} />;
          return (
            <List title={plural(rows.length, 'supplier')}>
              {rows.map((row) => (
                <Row
                  key={row.vendorId || row.name}
                  to={withParams('/org/suppliers/account', { id: row.vendorId, name: row.name, unnamed: !row.vendorId && !row.supplier ? 1 : '' })}
                  title={row.name}
                  sub={row.phone || (row.lastPurchaseAt && `Last purchase ${formatDate(row.lastPurchaseAt)}`)}
                  end={row.owed > 0 ? formatMoney(row.owed) : undefined}
                  endSub={row.owed > 0 ? 'you owe' : <span className="good-text">Settled</span>}
                />
              ))}
            </List>
          );
        }}
      </Loaded>
      {adding ? <SupplierSheet onClose={() => setAdding(false)} /> : null}
    </Page>
  );
}

export function SupplierAccount() {
  const navigate = useNavigate();
  const goBack = useGoBack('/org/suppliers');
  const [params] = useSearchParams();
  const [open, setOpen] = useState(null);
  const id = params.get('id');
  const name = params.get('name') || '';
  const suppliers = useGet('/purchases/suppliers');
  const supplier = suppliers.data?.find((row) => (id ? row.vendorId === id : row.name === name));
  const purchases = usePages(
    params.get('unnamed') ? '/purchases?noSupplier=1' : withParams('/purchases', { vendorId: id, supplier: supplier?.name || name })
  );

  return (
    <Page title={supplier?.name || name} back="/org/suppliers">
      <Loaded query={suppliers} rows={2}>
        {() =>
          supplier ? (
            <>
              <div className={`balance${supplier.owed > 0 ? '' : ' settled'}`}>
                <div className="balance-label">{supplier.owed > 0 ? 'You owe' : 'Balance'}</div>
                <div className="balance-amount">{supplier.owed > 0 ? formatMoney(supplier.owed) : 'Nothing due'}</div>
                {supplier.owed > 0 ? <div className="balance-sub">Open an unpaid purchase to pay it</div> : null}
              </div>
              {supplier.phone || supplier.vendorId ? (
                <div className="actions">
                  {supplier.phone ? <a className="btn small" href={`tel:${supplier.phone.replace(/[^\d+]/g, '')}`}><Icon name="phone" size={18} />Call</a> : null}
                  {supplier.vendorId ? (
                    <>
                      <button type="button" className="btn small" onClick={() => setOpen('edit')}><Icon name="edit" size={18} />Edit</button>
                      <button type="button" className="btn small danger-text" onClick={() => setOpen('delete')}><Icon name="trash" size={18} />Delete</button>
                    </>
                  ) : null}
                </div>
              ) : null}
              {supplier.address || supplier.email ? <Facts items={[['Address', supplier.address], ['Email', supplier.email]]} /> : null}
            </>
          ) : null
        }
      </Loaded>
      <Loaded query={purchases}>
        {(rows) =>
          rows.length === 0 ? <Empty title="No purchases yet" /> : (
            <List title="Purchases">{rows.map((purchase) => <PurchaseRow key={purchase._id} purchase={purchase} showDate />)}</List>
          )
        }
      </Loaded>
      <LoadMore query={purchases} />
      {open === 'delete' ? (
        <DeleteSheet kind="supplier" record={{ _id: supplier.vendorId, name: supplier.name }} onClose={() => setOpen(null)} onDone={goBack} />
      ) : null}
      {open === 'edit' ? (
        <SupplierSheet
          supplier={supplier}
          onClose={() => setOpen(null)}
          onSaved={(saved) => navigate(withParams('/org/suppliers/account', { id: saved.vendorId, name: saved.name }), { replace: true })}
        />
      ) : null}
    </Page>
  );
}
