import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth/AuthContext';
import { Screen, Section } from '../../components/ui';

export default function OrgLogin() {
  const { signIn, sessionEnded } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [organizationCode, setOrganizationCode] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const onSubmit = async (event) => {
    event.preventDefault();
    try {
      setBusy(true);
      setError('');
      const data = await api.organizationLogin({ organizationCode, email, password });
      await signIn(data.token, data.user);
      navigate(location.state?.from || '/org/home', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Section title="Organization Login" icon="ORG">
        {sessionEnded ? <div className="meta-text">Your session has ended. Please log in again.</div> : null}
        <form onSubmit={onSubmit}>
          <label className="field-label">Organization Code</label>
          <input className="input" value={organizationCode} onChange={(e) => setOrganizationCode(e.target.value)} placeholder="Organization code" />
          <label className="field-label">Email</label>
          <input className="input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" />
          <label className="field-label">Password</label>
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" />
          {error ? <div className="meta-text">{error}</div> : null}
          <div className="actions-row">
            <button className="btn secondary" type="submit" disabled={busy}>
              {busy ? 'Logging in...' : 'Login'}
            </button>
          </div>
        </form>
      </Section>
    </Screen>
  );
}
