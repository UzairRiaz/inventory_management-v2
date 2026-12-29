import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Empty, ErrorNote, Loaded, LoadMore, useToast } from '../components/Feedback';
import { Choice, Field, MoneyInput, PasswordInput, SelectInput, TextInput } from '../components/Form';
import { Icon } from '../components/Icon';
import { menuFor, Page } from '../components/Layout';
import { Badge, DayList, Facts, List, Row } from '../components/List';
import { DeleteSheet, FormSheet, Sheet } from '../components/Sheet';
import { useGet, usePages, useSave } from '../data';
import { formatDate, formatTime } from '../utils/dates';
import { capitalize, formatMoney } from '../utils/format';

const MIN_PASSWORD = 8;
const addButton = (label, onClick) => <button type="button" className="btn small" onClick={onClick}>{label}</button>;

// ── Menu ──────────────────────────────────────────────────

export function Menu() {
  const { canManage, isAdmin, signOut } = useAuth();
  return (
    <Page title="Menu" back="/org/home">
      {menuFor({ canManage, isAdmin }).map((group) => (
        <List key={group.title} title={group.title}>
          {group.items.map((item) => (
            <Row key={item.to} to={item.to} title={item.label} leading={<span className="row-icon"><Icon name={item.icon} /></span>} />
          ))}
        </List>
      ))}
      <button type="button" className="btn" onClick={signOut}><Icon name="logout" size={18} />Log out</button>
    </Page>
  );
}

// ── Warehouses ────────────────────────────────────────────

function WarehouseSheet({ onClose }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const submit = async () => {
    if (!name.trim()) return setError('Enter the warehouse name');
    if (await save({ name, location }, (body) => api.post('/warehouses', body), 'Warehouse added')) onClose();
    return undefined;
  };
  return (
    <FormSheet title="New warehouse" onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Field label="Name"><TextInput value={name} onChange={setName} placeholder="e.g. Main shop" /></Field>
      <Field label="Location" hint="Optional"><TextInput value={location} onChange={setLocation} /></Field>
    </FormSheet>
  );
}

/** `only` means it is the shop's only warehouse, which cannot be deleted. */
function WarehouseActions({ warehouse, only, onClose }) {
  const [deleting, setDeleting] = useState(false);
  return (
    <Sheet title={warehouse.name} onClose={onClose}>
      <Facts items={[['Location', warehouse.location || 'Not set']]} />
      <Link className="btn primary block" to={`/org/stock?show=${only ? 'all' : warehouse._id}`} replace>See stock</Link>
      {only ? null : <button type="button" className="btn danger-text block" onClick={() => setDeleting(true)}>Delete warehouse</button>}
      {deleting ? <DeleteSheet kind="warehouse" record={warehouse} onClose={() => setDeleting(false)} onDone={onClose} /> : null}
    </Sheet>
  );
}

export function Warehouses() {
  const { canManage } = useAuth();
  const query = useGet('/warehouses');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(null);
  return (
    <Page title="Warehouses" back="/org/menu" action={canManage && addButton('Add warehouse', () => setAdding(true))}>
      <Loaded query={query}>
        {(rows) =>
          rows.length === 0 ? <Empty title="No warehouses yet">Add the shop or godown where you keep stock.</Empty> : (
            <>
              <List>
                {rows.map((row) => {
                  const link = canManage ? { onClick: () => setOpen(row) } : { to: `/org/stock?show=${rows.length > 1 ? row._id : 'all'}` };
                  return <Row key={row._id} {...link} title={row.name} sub={row.location} />;
                })}
              </List>
              {open ? <WarehouseActions warehouse={open} only={rows.length === 1} onClose={() => setOpen(null)} /> : null}
            </>
          )
        }
      </Loaded>
      {adding ? <WarehouseSheet onClose={() => setAdding(false)} /> : null}
    </Page>
  );
}

// ── Credit and debit notes ────────────────────────────────

function NoteSheet({ onClose }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [form, setForm] = useState({ type: 'credit', customerName: '', amount: '', description: '', linkedTransactionId: '' });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    if (!form.customerName.trim()) return setError('Enter the customer name');
    if (await save({ ...form, amount: Number(form.amount || 0) }, (body) => api.post('/notes', body), 'Note saved')) onClose();
    return undefined;
  };
  return (
    <FormSheet title="New note" onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Choice label="Kind of note" value={form.type} onChange={set('type')} options={[{ value: 'credit', label: 'Credit note' }, { value: 'debit', label: 'Debit note' }]} />
      <Field label="Customer name"><TextInput value={form.customerName} onChange={set('customerName')} /></Field>
      <Field label="Amount"><MoneyInput value={form.amount} onChange={set('amount')} /></Field>
      <Field label="Description" hint="Optional"><TextInput value={form.description} onChange={set('description')} /></Field>
      <Field label="Reference number" hint="Optional"><TextInput value={form.linkedTransactionId} onChange={set('linkedTransactionId')} /></Field>
      <p className="hint">A note is a record only. It does not change the customer&apos;s balance. To change that, tap ＋ and choose Debit or credit entry.</p>
    </FormSheet>
  );
}

export function Notes() {
  const { canManage } = useAuth();
  const query = usePages('/notes');
  const [adding, setAdding] = useState(false);
  return (
    <Page title="Credit and debit notes" back="/org/menu" action={canManage && addButton('Add note', () => setAdding(true))}>
      <Loaded query={query}>
        {(notes) =>
          notes.length === 0 ? <Empty title="No notes yet" /> : (
            <List>
              {notes.map((note) => (
                <Row
                  key={note._id}
                  title={note.customerName}
                  sub={[formatDate(note.noteDate), note.description, note.linkedTransactionId].filter(Boolean).join(' · ')}
                  end={formatMoney(note.amount)}
                  endSub={note.type === 'credit' ? 'Credit' : 'Debit'}
                />
              ))}
            </List>
          )
        }
      </Loaded>
      <LoadMore query={query} />
      {adding ? <NoteSheet onClose={() => setAdding(false)} /> : null}
    </Page>
  );
}

// ── Users ─────────────────────────────────────────────────

const ROLES = [
  { value: 'staff', label: 'Staff: sales and payments' },
  { value: 'manager', label: 'Manager: also stock, buying and reports' },
];
const ROLE_NAMES = { admin: 'Admin', manager: 'Manager', staff: 'Staff' };

function NewUserSheet({ onClose }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'staff' });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    if (!form.name.trim() || !form.email.trim()) return setError('Enter the name and email');
    if (form.password.length < MIN_PASSWORD) return setError(`The password needs at least ${MIN_PASSWORD} characters`);
    if (await save(form, (body) => api.post('/users', body), 'User added')) onClose();
    return undefined;
  };
  return (
    <FormSheet title="New user" onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Field label="Name"><TextInput value={form.name} onChange={set('name')} autoComplete="off" /></Field>
      <Field label="Email" hint="Used to log in"><TextInput value={form.email} onChange={set('email')} type="email" autoCapitalize="none" autoComplete="off" /></Field>
      <Field label="Password" hint={`At least ${MIN_PASSWORD} characters`}><PasswordInput value={form.password} onChange={set('password')} autoComplete="new-password" /></Field>
      <Field label="Role"><SelectInput value={form.role} onChange={set('role')} options={ROLES} /></Field>
    </FormSheet>
  );
}

function UserSheet({ target, onClose }) {
  const { api } = useAuth();
  const { busy, error, save } = useSave();
  const [role, setRole] = useState(target.role);
  const [password, setPassword] = useState('');
  const update = async (payload, message) => {
    if (await save(payload, (body) => api.put(`/users/${target._id}`, body), message)) onClose();
  };
  const resetPassword = async () => {
    if (await save({ password }, (body) => api.post(`/users/${target._id}/password`, body), 'Password changed')) onClose();
  };
  return (
    <Sheet title={target.name} onClose={onClose}>
      <Field label="Role"><SelectInput value={role} onChange={setRole} options={ROLES} /></Field>
      <button type="button" className="btn" disabled={busy || role === target.role} onClick={() => update({ role }, 'Role changed')}>Save role</button>
      <Field label="New password" hint={`At least ${MIN_PASSWORD} characters`}><PasswordInput value={password} onChange={setPassword} autoComplete="new-password" /></Field>
      <button type="button" className="btn" disabled={busy || password.length < MIN_PASSWORD} onClick={resetPassword}>Reset password</button>
      <ErrorNote message={error} />
      <button
        type="button"
        className={`btn${target.isActive ? ' danger-text' : ''}`}
        disabled={busy}
        onClick={() => update({ isActive: !target.isActive }, target.isActive ? 'Login deactivated' : 'Login activated')}
      >
        {target.isActive ? 'Deactivate login' : 'Activate login'}
      </button>
      {target.isActive ? <p className="hint">Deactivating logs this person out at once. Their past records stay.</p> : null}
    </Sheet>
  );
}

export function Users() {
  const { isAdmin } = useAuth();
  const query = useGet('/users');
  const [open, setOpen] = useState(null);
  return (
    <Page title="Users" back="/org/menu" action={isAdmin && addButton('Add user', () => setOpen('new'))}>
      <Loaded query={query}>
        {(users) => (
          <List>
            {users.map((user) => (
              <Row
                key={user._id}
                title={user.name}
                sub={user.email}
                end={ROLE_NAMES[user.role]}
                endSub={user.isActive ? undefined : <Badge tone="bad">Deactivated</Badge>}
                onClick={isAdmin && user.role !== 'admin' ? () => setOpen(user) : undefined}
              />
            ))}
          </List>
        )}
      </Loaded>
      {open === 'new' ? <NewUserSheet onClose={() => setOpen(null)} /> : null}
      {open?._id ? <UserSheet target={open} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}

// ── Activity ──────────────────────────────────────────────

const ACTIONS = {
  SALE_CREATE: 'Made a sale',
  SALE_UPDATE: 'Edited a sale',
  SALE_VOID: 'Cancelled a sale',
  SALE_DELETE: 'Deleted a sale',
  QUOTATION_CREATE: 'Made a quotation',
  QUOTATION_UPDATE: 'Edited a quotation',
  QUOTATION_VOID: 'Cancelled a quotation',
  SALE_PAYMENT_RECEIVED: 'Received a payment',
  SALE_PAYMENT_VOID: 'Cancelled a payment',
  RECEIPT_CREATE: 'Received a payment',
  RECEIPT_VOID: 'Cancelled a payment',
  CUSTOMER_PAYMENT: 'Received an old balance payment',
  ACCOUNT_ENTRY_CREATE: 'Added a debit or credit entry',
  ACCOUNT_ENTRY_VOID: 'Cancelled a debit or credit entry',
  SUPPLIER_ENTRY_CREATE: 'Added a supplier entry',
  SUPPLIER_ENTRY_VOID: 'Cancelled a supplier entry',
  STOCK_ADJUST: 'Adjusted stock',
  STOCK_CLEAR: 'Set stock to zero',
  LEDGER_CREATE: 'Added a cash book entry',
  LEDGER_UPDATE: 'Edited a cash book entry',
  LEDGER_VOID: 'Cancelled a cash book entry',
  CASH_CLOSING: 'Closed the day',
  SHOP_UPDATE: 'Changed the shop details',
  ITEM_DELETE: 'Deleted an item',
  ITEM_RESTORE: 'Brought back an item',
  CUSTOMER_DELETE: 'Deleted a customer',
  CUSTOMER_RESTORE: 'Brought back a customer',
  VENDOR_DELETE: 'Deleted a supplier',
  VENDOR_RESTORE: 'Brought back a supplier',
  WAREHOUSE_DELETE: 'Deleted a warehouse',
  WAREHOUSE_RESTORE: 'Brought back a warehouse',
};

/** SOME_NEW_ACTION becomes "Some new action". */
const actionName = (type) => ACTIONS[type] || capitalize(String(type || '').replace(/_/g, ' ').toLowerCase());

const DETAIL_NAMES = { sellingTotal: 'Total', totalAmount: 'Total', amount: 'Amount', incomingAmount: 'Amount', remainingAmount: 'Still due', counted: 'Cash counted', difference: 'Difference', takenOut: 'Taken out' };

function activityFacts({ details = {} }) {
  return [
    ['Customer', details.customerName],
    ['Item', details.itemName],
    ['Name', details.name],
    ['Supplier', details.supplier],
    ['Kind', { debit: 'Debit', credit: 'Credit' }[details.type]],
    ['Quantity', details.quantity],
    ...Object.entries(DETAIL_NAMES).map(([key, label]) => [label, typeof details[key] === 'number' && formatMoney(details[key])]),
    ['Reason', details.requestData?.reason],
  ];
}

export function Activity() {
  const query = usePages('/activity');
  const [open, setOpen] = useState(null);
  return (
    <Page title="Activity" back="/org/menu">
      <p className="hint">Kept for 90 days.</p>
      <Loaded query={query}>
        {(logs) =>
          logs.length === 0 ? <Empty title="Nothing yet" /> : (
            <DayList rows={logs} dateOf={(log) => log.createdAt}>
              {(log) => (
                <Row
                  key={log._id}
                  title={actionName(log.actionType)}
                  sub={[formatTime(log.createdAt), log.actorName, log.details?.customerName || log.details?.itemName || log.details?.name || log.details?.supplier].filter(Boolean).join(' · ')}
                  onClick={() => setOpen(log)}
                />
              )}
            </DayList>
          )
        }
      </Loaded>
      <LoadMore query={query} />
      {open ? (
        <Sheet title={actionName(open.actionType)} onClose={() => setOpen(null)}>
          <Facts
            items={[
              ['By', `${open.actorName} (${ROLE_NAMES[open.actorRole] || open.actorRole})`],
              ['When', `${formatDate(open.createdAt)}, ${formatTime(open.createdAt)}`],
              ...activityFacts(open),
            ]}
          />
        </Sheet>
      ) : null}
    </Page>
  );
}

// ── My account ────────────────────────────────────────────

export function Account() {
  const { api, user, signIn, signOut } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const { busy, error, setError, save } = useSave();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    if (newPassword.length < MIN_PASSWORD) return setError(`The new password needs at least ${MIN_PASSWORD} characters`);
    const saved = await save({ currentPassword, newPassword }, (body) => api.post('/auth/change-password', body));
    if (saved) {
      signIn(saved.token, user);
      toast('Password changed. Your other devices are logged out.');
      navigate('/org/menu', { replace: true });
    }
    return undefined;
  };

  return (
    <Page title="My account" back="/org/menu">
      <Facts items={[['Name', user.name], ['Email', user.email], ['Role', ROLE_NAMES[user.role]], ['Shop', user.organizationName]]} />
      <form className="form" onSubmit={submit}>
        <div className="list-head"><h2>Change password</h2></div>
        <Field label="Current password"><PasswordInput value={currentPassword} onChange={setCurrentPassword} autoComplete="current-password" /></Field>
        <Field label="New password" hint={`At least ${MIN_PASSWORD} characters`}><PasswordInput value={newPassword} onChange={setNewPassword} autoComplete="new-password" /></Field>
        <ErrorNote message={error} />
        <button type="submit" className="btn primary" disabled={busy || !currentPassword}>{busy ? 'Saving…' : 'Change password'}</button>
      </form>
      <button type="button" className="btn" onClick={signOut}><Icon name="logout" size={18} />Log out</button>
    </Page>
  );
}

// ── Super admin ───────────────────────────────────────────

function OrganizationSheet({ onClose }) {
  const { api } = useAuth();
  const { busy, error, setError, save } = useSave();
  const [form, setForm] = useState({ organizationName: '', organizationCode: '', adminName: '', adminEmail: '', adminPassword: '' });
  const set = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    if (Object.values(form).some((value) => !value.trim())) return setError('Fill in every field');
    if (form.adminPassword.length < MIN_PASSWORD) return setError(`The password needs at least ${MIN_PASSWORD} characters`);
    const saved = await save(form, (body) => api.post('/superadmin/organizations/with-admin', body), 'Organization created');
    if (saved) onClose();
    return undefined;
  };
  return (
    <FormSheet title="New organization" onClose={onClose} onSubmit={submit} busy={busy} error={error}>
      <Field label="Shop name"><TextInput value={form.organizationName} onChange={set('organizationName')} autoComplete="off" /></Field>
      <Field label="Shop code" hint="Used to log in"><TextInput value={form.organizationCode} onChange={(value) => set('organizationCode')(value.toUpperCase())} autoCapitalize="characters" autoComplete="off" /></Field>
      <Field label="Admin name"><TextInput value={form.adminName} onChange={set('adminName')} autoComplete="off" /></Field>
      <Field label="Admin email"><TextInput value={form.adminEmail} onChange={set('adminEmail')} type="email" autoCapitalize="none" autoComplete="off" /></Field>
      <Field label="Admin password" hint={`At least ${MIN_PASSWORD} characters`}><PasswordInput value={form.adminPassword} onChange={set('adminPassword')} autoComplete="new-password" /></Field>
    </FormSheet>
  );
}

export function SuperAdmin() {
  const { signOut } = useAuth();
  const query = useGet('/organizations');
  const [adding, setAdding] = useState(false);
  return (
    <div className="page">
      <header className="page-header">
        <h1>Organizations</h1>
        {addButton('Add', () => setAdding(true))}
        <button type="button" className="icon-btn" onClick={signOut} aria-label="Log out"><Icon name="logout" /></button>
      </header>
      <main className="page-body">
        <Loaded query={query}>
          {(organizations) =>
            organizations.length === 0 ? <Empty title="No organizations yet" /> : (
              <List>
                {organizations.map((row) => <Row key={row._id} title={row.name} sub={`Added ${formatDate(row.createdAt)}`} end={row.code} endSub="shop code" />)}
              </List>
            )
          }
        </Loaded>
      </main>
      {adding ? <OrganizationSheet onClose={() => setAdding(false)} /> : null}
    </div>
  );
}
