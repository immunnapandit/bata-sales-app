import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { config } from '../config';
import Icon from './ui/Icon';
import { ErrorBoundary } from './ui/feedback';

const NAV = [
  { section: 'Sales' },
  { to: '/sales', label: 'Uploads & orders', icon: 'orders' },
  { section: 'Inventory' },
  { to: '/plan-assortment', label: 'Plan assortment', icon: 'inventory' },
];

export default function Layout() {
  const { user, logout, canLogout } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setNavOpen(false), [location.pathname]);

  const initials = (user?.name || user?.email || '?')
    .split(/[\s@.]/)
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  return (
    <div className="shell">
      <header className="topbar">
        <button className="icon-btn menu-toggle" onClick={() => setNavOpen((o) => !o)} aria-label="Open navigation" aria-expanded={navOpen}>
          <Icon name="menu" size={18} />
        </button>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <span>
            Sales Order Hub
            <small>D365 Finance &amp; Operations</small>
          </span>
        </div>
        <span className="env-pill">
          {config.workspace} · {config.company}
        </span>
        {config.demoMode ? (
          <span className="env-pill demo">DEMO DATA</span>
        ) : (
          config.environmentLabel && <span className="env-pill">{config.environmentLabel}</span>
        )}
        <div className="topbar-spacer" />
        <div className="user-menu">
          <div className="user-name">
            {user?.name}
            <small>{user?.email}</small>
          </div>
          <span className="avatar" aria-hidden="true">
            {initials}
          </span>
          {canLogout && (
            <button className="icon-btn" onClick={logout} title="Sign out" aria-label="Sign out">
              <Icon name="logout" size={18} />
            </button>
          )}
        </div>
      </header>

      <nav className={`sidebar ${navOpen ? 'open' : ''}`} aria-label="Main">
        {NAV.map((n, i) =>
          n.section ? (
            <div key={i} className="nav-section">
              {n.section}
            </div>
          ) : (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Icon name={n.icon} size={18} /> {n.label}
            </NavLink>
          )
        )}
        <div className="sidebar-foot">Version {config.version}</div>
      </nav>

      <main className="main" id="main">
        <div className="content">
          <ErrorBoundary key={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </div>
      </main>
    </div>
  );
}
