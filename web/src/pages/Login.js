import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { login } from '../api';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote } from '../components/Feedback';
import { Field, PasswordInput, TextInput } from '../components/Form';
import { useRemembered } from '../utils/hooks';

function LoginForm({ title, intro, onLogin, fields, children }) {
  const { signIn, sessionEnded } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { token, user } = await onLogin(password);
      signIn(token, user);
      navigate(location.state?.from || '/', { replace: true });
    } catch (failure) {
      setError(failure.message === 'Invalid credentials' ? 'These details do not match. Check them and try again.' : failure.message);
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <div>
        <h1>{title}</h1>
        <p>{sessionEnded ? 'Your session has ended. Please log in again.' : intro}</p>
      </div>
      <form className="form" onSubmit={submit}>
        {fields}
        <Field label="Password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" required />
        </Field>
        <ErrorNote message={error} />
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
      </form>
      {children}
    </main>
  );
}

const emailProps = { type: 'email', autoComplete: 'username', autoCapitalize: 'none', required: true };

export function OrganizationLogin() {
  const [code, setCode] = useRemembered('inventory.organizationCode');
  const [email, setEmail] = useState('');
  return (
    <LoginForm
      title="Inventory"
      intro="Log in to your shop."
      onLogin={(password) => login.organization({ organizationCode: code, email, password })}
      fields={
        <>
          <Field label="Shop code" hint="Given to you by your admin">
            <TextInput value={code} onChange={setCode} autoCapitalize="characters" autoComplete="organization" required />
          </Field>
          <Field label="Email"><TextInput value={email} onChange={setEmail} {...emailProps} /></Field>
        </>
      }
    >
      <Link className="link-btn" to="/login/superadmin">Super admin login</Link>
    </LoginForm>
  );
}

export function SuperAdminLogin() {
  const [email, setEmail] = useState('');
  return (
    <LoginForm
      title="Super admin"
      intro="For managing organizations."
      onLogin={(password) => login.superadmin({ email, password })}
      fields={<Field label="Email"><TextInput value={email} onChange={setEmail} {...emailProps} /></Field>}
    >
      <Link className="link-btn" to="/login">Back to shop login</Link>
    </LoginForm>
  );
}
