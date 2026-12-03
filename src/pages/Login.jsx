import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import Icon from '../components/ui/Icon';

// Shown only in demo mode. In the deployed app, Azure App Service signs users in
// with their organisation account before the app loads.
export default function Login() {
  const { demoLogin } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('demo.sales@bata.com');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');

  const submit = (e) => {
    e.preventDefault();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setError('Enter a valid work email.');
    if (!password) return setError('Enter your password.');
    demoLogin(email);
    navigate('/sales', { replace: true });
    return undefined;
  };

  return (
    <div className="login">
      <aside className="login-aside">
        <div className="brand" style={{ width: 'auto', padding: 0 }}>
          <span className="brand-mark" aria-hidden="true" />
          <span>Sales Order Hub</span>
        </div>
        <div style={{ position: 'relative', zIndex: 1 }}>
          <h1>Sales orders for the Bata sales team, without opening D365.</h1>
          <p>Upload the day&apos;s sales lines from Excel and follow every row until its sales order is ready.</p>
          <ul className="login-points">
            <li>
              <Icon name="upload" size={18} /> Excel upload with row-by-row checks
            </li>
            <li>
              <Icon name="clock" size={18} /> Live status of every uploaded row
            </li>
            <li>
              <Icon name="orders" size={18} /> Orders, line groups, size matrix and discounts
            </li>
          </ul>
        </div>
        <span className="muted" style={{ fontSize: 12, position: 'relative', zIndex: 1 }}>
          Connected to Dynamics 365 Finance &amp; Operations
        </span>
      </aside>

      <main className="login-main">
        <form className="login-card" onSubmit={submit} noValidate>
          <h2>Sign in</h2>
          <p className="sub">Workspace: BATA</p>
          <div className="form-field">
            <label htmlFor="email">Work email</label>
            <input id="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
          </div>
          <div className="form-field">
            <label htmlFor="pw">Password</label>
            <input id="pw" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>
          {error && (
            <div className="error-panel compact" role="alert">
              <Icon name="alert" size={16} />
              <div>{error}</div>
            </div>
          )}
          <button className="btn btn-primary btn-block">Sign in</button>
          <div className="demo-note">
            <strong>Demo mode.</strong> Sample data only; any password works. Use <strong>demo.sales@bata.com</strong> to see sample uploads.
            Each user sees only their own uploads and orders.
          </div>
        </form>
      </main>
    </div>
  );
}
