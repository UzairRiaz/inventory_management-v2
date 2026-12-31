import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { withParams } from '../api';
import { useAuth } from '../auth/AuthContext';
import { Empty, Loaded, LoadMore } from '../components/Feedback';
import { Chips, Choice, Field, MethodField, MoneyInput, SearchBox, SelectInput, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { Badge, DayList, Facts, Row } from '../components/List';
import { PeriodPicker, usePeriod } from '../components/Period';
import { FormSheet, Sheet, VoidSheet } from '../components/Sheet';
import { useGet, usePages, useSave } from '../data';
import { formatDateTime, fromDateTimeInput, toDateTimeInput } from '../utils/dates';
import { capitalize, formatMoney, methodName, METHODS, unusualMethod } from '../utils/format';
import { useSettled, useUrlState } from '../utils/hooks';

// The API knows the last one by its name: it is not an expense, and does not lower the profit.
const EXPENSES = ['Rent', 'Salary', 'Electricity', 'Transport', 'Other', 'Owner took money'];

function EntrySheet({ entry, onClose }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const startDate = toDateTimeInput(entry?.entryDate || new Date());
  const [type, setType] = useState(entry?.type || 'debit');
  const [amount, setAmount] = useState(entry ? String(entry.amount) : '');
  const [category, setCategory] = useState(entry?.category || '');
  const [description, setDescription] = useState(entry?.description || '');
  const [method, setMethod] = useState(entry ? entry.method || '' : 'cash');
  const [entryDate, setEntryDate] = useState(startDate);

  const submit = async () => {
    if (!(Number(amount) > 0)) return setError('Enter the amount');
    if (!description.trim() && !category) return setError('Say what this was for');
    const payload = {
      type,
      amount: Number(amount),
      category: type === 'debit' ? category : '',
      description: description.trim() || category,
      ...(method && { method }),
      ...(entryDate !== startDate && { entryDate: fromDateTimeInput(entryDate) }),
    };
    const saved = await save(
      payload,
      (body) => (entry ? api.put(`/ledger/${entry._id}`, body) : api.post('/ledger', body)),
      entry ? 'Entry updated' : 'Entry saved'
    );
    if (saved) onClose();
    return undefined;
  };

  return (
    <FormSheet title={entry ? 'Edit entry' : 'New entry'} onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Choice label="Direction" value={type} onChange={setType} options={[{ value: 'debit', label: 'Money out' }, { value: 'credit', label: 'Money in' }]} />
      <Field label="Amount"><MoneyInput className="input big" value={amount} onChange={setAmount} /></Field>
      <MethodField value={method} onChange={setMethod} />
      {type === 'debit' ? (
        <Chips
          label="Kind"
          value={category}
          onChange={(value) => setCategory(value === category ? '' : value)}
          options={[...new Set([...EXPENSES, ...(category ? [category] : [])])].map((value) => ({ value, label: value }))}
        />
      ) : null}
      <Field label="What for" hint={type === 'debit' && category ? 'Optional' : undefined}>
        <TextInput value={description} onChange={setDescription} placeholder={type === 'debit' ? 'e.g. December shop rent' : 'e.g. Owner added cash'} />
      </Field>
      <Field label="Date">
        <input className="input" type="datetime-local" value={entryDate} onChange={(event) => setEntryDate(event.target.value)} />
      </Field>
    </FormSheet>
  );
}

/** Where an automatic entry came from. */
function sourceLink(entry) {
  if (entry.linkedSale) return `/org/sales/${entry.linkedSale}`;
  if (entry.linkedPurchase) return `/org/purchases/${entry.linkedPurchase}`;
  if (entry.linkedCustomer) return `/org/customers/${entry.linkedCustomer}`;
  if (entry.linkedVendor) return `/org/suppliers/account?id=${entry.linkedVendor}`;
  return null;
}

function EntryDetails({ entry, onEdit, onClose }) {
  const { api, isAdmin } = useAuth();
  const navigate = useNavigate();
  const [voiding, setVoiding] = useState(false);
  const link = sourceLink(entry);
  const canChange = !entry.automatic && entry.status !== 'void';

  return (
    <Sheet title={entry.type === 'credit' ? 'Money in' : 'Money out'} onClose={onClose}>
      <Facts
        items={[
          ['Amount', formatMoney(entry.amount)],
          ['For', entry.description],
          ['Kind', capitalize(entry.category)],
          ['Paid with', methodName(entry.method || 'none')],
          ['Date', formatDateTime(entry.entryDate)],
          ['Item', entry.item?.name],
          ['Entered by', entry.source === 'backfill' ? 'Added later from old records' : entry.createdBy?.name],
          ['Cancelled', entry.status === 'void' && `${formatDateTime(entry.voidedAt)} by ${entry.voidedBy}`],
          ['Reason', entry.voidReason],
        ]}
      />
      {entry.automatic ? <p className="hint">This entry was made by the app. To correct it, change the sale, payment, purchase or account entry it came from.</p> : null}
      {link ? (
        <button
          type="button"
          className="btn"
          onClick={() => {
            navigate(link, { replace: true });
            onClose();
          }}
        >
          Open {(entry.linkedSale && 'sale') || (entry.linkedPurchase && 'purchase') || (entry.linkedVendor ? 'supplier' : 'customer')}
        </button>
      ) : null}
      {canChange ? (
        <div className="actions">
          <button type="button" className="btn" onClick={onEdit}>Edit</button>
          {isAdmin ? <button type="button" className="btn danger-text" onClick={() => setVoiding(true)}>Cancel entry</button> : null}
        </div>
      ) : null}
      {voiding ? (
        <VoidSheet
          title="Cancel entry"
          path={`/ledger/${entry._id}/void`}
          send={api.post}
          effect="This entry leaves the cash book totals."
          message="Entry cancelled"
          onClose={() => setVoiding(false)}
          onDone={onClose}
        />
      ) : null}
    </Sheet>
  );
}

export default function CashBook() {
  const period = usePeriod();
  const [show, setShow] = useUrlState('show', 'all');
  const [method, setMethod] = useUrlState('method', 'all');
  const [kind, setKind] = useUrlState('kind');
  const [search, setSearch] = useUrlState('q');
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState(null);
  const [editing, setEditing] = useState(null);

  const range = { ...period.range, method: method === 'all' ? '' : method, kind };
  const filters = {
    ...range,
    q: useSettled(search.trim()),
    type: ['credit', 'debit'].includes(show) ? show : '',
    filter: show === 'void' ? 'void' : '',
  };
  const totals = useGet(withParams('/ledger/profit/summary', range));
  const query = usePages(withParams('/ledger', filters));

  return (
    <Page title="Cash book" back="/org/menu" action={<button type="button" className="btn primary small" onClick={() => setAdding(true)}>Add entry</button>}>
      <PeriodPicker {...period} />
      {kind ? (
        <div className="list-head">
          <h2>Only: {kind === 'none' ? 'no kind chosen' : capitalize(kind)}</h2>
          <button type="button" className="link-btn" onClick={() => setKind('')}>Show all entries</button>
        </div>
      ) : null}
      <SelectInput
        aria-label="Paid with"
        value={method}
        onChange={setMethod}
        options={[{ value: 'all', label: 'Cash, bank and all others' }, ...METHODS, { value: 'none', label: methodName('none') }]}
      />
      <div className="figures wide">
        <div><span>Money in</span><strong className="good-text">{formatMoney(totals.data?.creditTotal)}</strong></div>
        <div><span>Money out</span><strong>{formatMoney(totals.data?.debitTotal)}</strong></div>
        <div><span>Difference</span><strong>{formatMoney(totals.data?.profit)}</strong></div>
      </div>
      {method === 'all' && totals.data?.methods.length > 1 ? (
        <Facts
          items={totals.data.methods.map((row) => [
            methodName(row.method),
            [row.in > 0 && `${formatMoney(row.in)} in`, row.out > 0 && `${formatMoney(row.out)} out`].filter(Boolean).join(', '),
          ])}
        />
      ) : null}
      <SearchBox value={search} onChange={setSearch} placeholder="Search entries" />
      <Chips
        label="Show"
        value={show}
        onChange={setShow}
        options={[
          { value: 'all', label: 'All' },
          { value: 'credit', label: 'Money in' },
          { value: 'debit', label: 'Money out' },
          { value: 'void', label: 'Cancelled' },
        ]}
      />
      <Loaded query={query}>
        {(entries) =>
          entries.length === 0 ? <Empty title="No entries in this period" /> : (
            <DayList rows={entries} dateOf={(entry) => entry.entryDate}>
              {(entry) => (
                <Row
                  key={entry._id}
                  onClick={() => setSelected(entry)}
                  title={entry.description}
                  sub={
                    <>
                      {[capitalize(entry.category), unusualMethod(entry.method)].filter(Boolean).join(' · ')}{' '}
                      {entry.source === 'backfill' ? <Badge>Added later</Badge> : null}
                    </>
                  }
                  end={<span className={entry.type === 'credit' ? 'good-text' : ''}>{entry.type === 'credit' ? '+' : '−'} {formatMoney(entry.amount)}</span>}
                />
              )}
            </DayList>
          )
        }
      </Loaded>
      <LoadMore query={query} />
      {adding ? <EntrySheet onClose={() => setAdding(false)} /> : null}
      {selected ? <EntryDetails entry={selected} onEdit={() => setEditing(selected)} onClose={() => setSelected(null)} /> : null}
      {editing ? (
        <EntrySheet
          entry={editing}
          onClose={() => {
            setEditing(null);
            setSelected(null);
          }}
        />
      ) : null}
    </Page>
  );
}
