import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api';
import { useAuth } from '../../../auth/AuthContext';
import { Badge, ErrorBanner, Modal, PageHeader, RecordList, Screen, Section, Select } from '../../../components/ui';

const ROLE_OPTIONS = [
  { label: 'Staff — sales and payments', value: 'staff' },
  { label: 'Manager — also stock, purchases and reports', value: 'manager' },
];

function UserModal({ target, onClose, onSaved }) {
  const { token } = useAuth();
  const [role, setRole] = useState(target.role);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (action) => {
    setBusy(true);
    setError('');
    try {
      await action();
      await onSaved();
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title={target.name} onClose={onClose}>
      <div className="meta-text">{target.email}</div>
      <div className="field-label">Role</div>
      <Select value={role} onChange={setRole} items={ROLE_OPTIONS} />
      <div className="actions-row">
        <button type="button" className="btn" disabled={busy || !role || role === target.role} onClick={() => run(() => api.updateUser(token, target._id, { role }))}>
          Save role
        </button>
      </div>

      <label className="field-label" htmlFor="reset-password">New password</label>
      <input
        id="reset-password"
        className="input"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="At least 8 characters"
      />
      <div className="actions-row">
        <button type="button" className="btn" disabled={busy || password.length < 8} onClick={() => run(() => api.resetUserPassword(token, target._id, password))}>
          Reset password
        </button>
      </div>

      <ErrorBanner message={error} />
      <div className="actions-row">
        <button
          type="button"
          className={`btn ${target.isActive ? 'danger' : 'success'}`}
          disabled={busy}
          onClick={() => run(() => api.updateUser(token, target._id, { isActive: !target.isActive }))}
        >
          {target.isActive ? 'Deactivate login' : 'Activate login'}
        </button>
      </div>
      {target.isActive ? <div className="meta-text">Deactivating logs this person out at once. Their past records stay.</div> : null}
    </Modal>
  );
}

function ChangeMyPassword() {
  const { token, user, signIn } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const save = async (event) => {
    event.preventDefault();
    setError('');
    setMessage('');
    try {
      const data = await api.changeMyPassword(token, { currentPassword, newPassword });
      await signIn(data.token, user);
      setCurrentPassword('');
      setNewPassword('');
      setMessage('Password changed. Your other devices have been logged out.');
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <Section title="My Password" icon="USR">
      <form onSubmit={save}>
        <label className="field-label" htmlFor="current-password">Current password</label>
        <input id="current-password" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        <label className="field-label" htmlFor="new-password">New password</label>
        <input id="new-password" className="input" type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="At least 8 characters" />
        <ErrorBanner message={error} />
        {message ? <div className="meta-text">{message}</div> : null}
        <div className="actions-row">
          <button className="btn" type="submit" disabled={!currentPassword || newPassword.length < 8}>Change password</button>
        </div>
      </form>
    </Section>
  );
}

export default function UsersSetup() {
  const { token, user } = useAuth();
  const [users, setUsers] = useState([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('staff');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const isAdmin = user.role === 'admin';
  const canViewUsers = user.role !== 'staff';

  const loadUsers = useCallback(async () => {
    if (!canViewUsers) return;
    try {
      const data = await api.getUsers(token);
      setUsers(data);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [token, canViewUsers]);

  const createUser = async (event) => {
    event.preventDefault();
    try {
      await api.createUser(token, { name, email, password, role });
      setName('');
      setEmail('');
      setPassword('');
      setRole('staff');
      await loadUsers();
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  return (
    <Screen>
      <PageHeader title="Users" backTo="/org/setup" />
      {canViewUsers ? (
        <Section title="Organization Users" icon="USR">
          {isAdmin ? (
            <form onSubmit={createUser}>
              <label className="field-label" htmlFor="user-name">Name</label>
              <input id="user-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
              <label className="field-label" htmlFor="user-email">Email</label>
              <input id="user-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" />
              <label className="field-label" htmlFor="user-password">Password</label>
              <input id="user-password" className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" />
              <div className="field-label">Role</div>
              <Select value={role} onChange={setRole} items={ROLE_OPTIONS} />
              <div className="actions-row">
                <button className="btn" type="submit" disabled={!name || !email || !role || password.length < 8}>Create User</button>
              </div>
            </form>
          ) : (
            <div className="meta-text">Only admins can create users.</div>
          )}
          <ErrorBanner message={error} />
          <RecordList
            title="Users"
            data={users}
            mobileLayout="cards"
            columns={[
              { key: 'name', title: 'Name' },
              { key: 'email', title: 'Email' },
              { key: 'role', title: 'Role' },
              {
                key: 'isActive',
                title: 'Login',
                render: (row) => <Badge variant={row.isActive ? 'success' : 'danger'}>{row.isActive ? 'Active' : 'Deactivated'}</Badge>,
              },
            ]}
            onRowPress={isAdmin ? (item) => item.role !== 'admin' && setSelected(item) : undefined}
          />
        </Section>
      ) : null}

      <ChangeMyPassword />

      {selected ? <UserModal target={selected} onClose={() => setSelected(null)} onSaved={loadUsers} /> : null}
    </Screen>
  );
}
