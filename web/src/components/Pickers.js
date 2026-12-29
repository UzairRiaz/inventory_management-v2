import React, { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useGet, useSave } from '../data';
import { isRaw } from '../stock';
import { formatMoney, formatNumber, matches, sameText } from '../utils/format';
import { Empty, Loaded } from './Feedback';
import { Field, MoneyInput, SearchBox, TextInput } from './Form';
import { Icon } from './Icon';
import { balanceEnd, List, Row } from './List';
import { FormSheet, Sheet } from './Sheet';

const plusIcon = <span className="row-icon"><Icon name="plus" /></span>;

/** Adds or edits a customer. */
export function CustomerSheet({ customer, name = '', onClose, onSaved }) {
  const { api, canManage } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [form, setForm] = useState({
    name: customer?.name || name,
    phone: customer?.phone || '',
    address: customer?.address || '',
    email: customer?.email || '',
    openingBalance: customer?.openingBalance ? String(customer.openingBalance) : '',
  });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    if (!form.name.trim()) return setError('Enter the customer name');
    const { openingBalance, ...details } = form;
    const payload = { ...details, ...(canManage && { openingBalance: Number(openingBalance || 0) }) };
    const saved = await save(
      payload,
      (body) => (customer ? api.put(`/customers/${customer._id}`, body) : api.post('/customers', body)),
      customer ? 'Customer updated' : 'Customer added'
    );
    if (saved) {
      onClose();
      onSaved?.(saved);
    }
    return undefined;
  };

  return (
    <FormSheet title={customer ? 'Edit customer' : 'New customer'} onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Field label="Name"><TextInput value={form.name} onChange={set('name')} autoComplete="off" /></Field>
      <Field label="Phone" hint="For calls and WhatsApp">
        <TextInput value={form.phone} onChange={set('phone')} type="tel" autoComplete="off" />
      </Field>
      <Field label="Address"><TextInput value={form.address} onChange={set('address')} autoComplete="off" /></Field>
      <Field label="Email"><TextInput value={form.email} onChange={set('email')} type="email" autoComplete="off" /></Field>
      {canManage ? (
        <Field label="Old balance" hint="Owed from before this app">
          <MoneyInput value={form.openingBalance} onChange={set('openingBalance')} />
        </Field>
      ) : null}
    </FormSheet>
  );
}

/**
 * Chooses a customer. With `allowWalkIn` a name can be used once without saving it, for this
 * `paper` only. A quotation needs a name, so it offers no nameless walk-in customer.
 * `owing` lists the customers who owe something first.
 */
export function CustomerPicker({ allowWalkIn, paper = 'sale', owing, onPick, onClose }) {
  const query = useGet('/customers/balances');
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const typed = search.trim();
  const canWalkIn = allowWalkIn && (paper === 'sale' || typed);

  const pick = (customer) => {
    onPick(customer);
    onClose();
  };

  return (
    <Sheet title="Choose customer" onClose={onClose} tall>
      <SearchBox value={search} onChange={setSearch} placeholder="Search or type a new name" />
      <Loaded query={query}>
        {(customers) => {
          const found = customers.filter((row) => row.customerId && matches(typed, row.name, row.phone));
          const groups = owing
            ? [['Customers who owe', found.filter((row) => row.total > 0)], ['Other customers', found.filter((row) => row.total <= 0)]]
            : [['Saved customers', found]];
          const known = customers.some((row) => row.customerId && sameText(row.name, typed));
          return (
            <>
              {canWalkIn || (typed && !known && !owing) ? (
                <List>
                  {canWalkIn ? (
                    <Row
                      title={typed ? `Use “${typed}” for this ${paper} only` : 'Walk-in customer'}
                      sub="Not saved in your customer list"
                      onClick={() => pick({ name: typed || 'Walk-in customer', walkIn: true })}
                    />
                  ) : null}
                  {typed && !known && !owing ? (
                    <Row title={`Add “${typed}” as a customer`} leading={plusIcon} onClick={() => setAdding(true)} />
                  ) : null}
                </List>
              ) : null}
              {groups
                .filter(([, rows]) => rows.length > 0)
                .map(([title, rows]) => (
                  <List key={title} title={title}>
                    {rows.map((row) => (
                      <Row key={row.customerId} title={row.name} sub={row.phone} {...balanceEnd(row.total)} onClick={() => pick(row)} />
                    ))}
                  </List>
                ))}
              {found.length === 0 && owing ? <Empty title={typed ? 'No match' : 'No customers yet'} /> : null}
            </>
          );
        }}
      </Loaded>
      {adding ? (
        <CustomerSheet
          name={typed}
          onClose={() => setAdding(false)}
          onSaved={(customer) => pick({ customerId: customer._id, name: customer.name, phone: customer.phone, total: customer.openingBalance || 0 })}
        />
      ) : null}
    </Sheet>
  );
}

/** Chooses one item. */
export function ItemPicker({ items, onPick, onClose }) {
  const [search, setSearch] = useState('');
  const found = items.filter((item) => matches(search.trim(), item.name, item.sku, ...(item.tags || [])));
  return (
    <Sheet title="Choose item" onClose={onClose} tall>
      <SearchBox value={search} onChange={setSearch} placeholder="Search items" />
      {found.length === 0 ? <Empty title="No items found" /> : (
        <List>
          {found.map((item) => (
            <Row
              key={item._id}
              title={item.name}
              sub={isRaw(item) ? 'Raw material' : formatMoney(item.sellingPrice)}
              end={item.quantity !== undefined ? formatNumber(item.quantity) : undefined}
              endSub={item.quantity !== undefined ? 'in stock' : undefined}
              onClick={() => {
                onPick(item);
                onClose();
              }}
            />
          ))}
        </List>
      )}
    </Sheet>
  );
}
