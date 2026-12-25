import { Link } from 'react-router-dom';
import Icon from './Icon';

const TONES = {
  // buffer
  Processed: 'success',
  'Mutation Applied': 'info',
  Error: 'danger',
  'Not processed': 'warning',
  Validated: 'warning',
  Importing: 'warning',
  Processing: 'warning',
  // order / line
  'Open order': 'info',
  Delivered: 'success',
  Invoiced: 'success',
  Cancelled: 'danger',
  // workflow / line group
  Draft: 'neutral',
  Approved: 'success',
  Pending: 'warning',
  'Credit hold': 'warning',
};

export function StatusBadge({ value, tone }) {
  if (!value) return <span className="muted">—</span>;
  return <span className={`badge badge-${tone ?? TONES[value] ?? 'neutral'}`}>{value}</span>;
}

export function PageHeader({ crumbs = [], title, subtitle, actions, meta }) {
  return (
    <header className="page-header">
      {crumbs.length > 0 && (
        <nav className="crumbs" aria-label="Breadcrumb">
          {crumbs.map((c, i) => (
            <span key={i} className="crumb">
              {c.to ? <Link to={c.to}>{c.label}</Link> : <span>{c.label}</span>}
              {i < crumbs.length - 1 && <Icon name="chevronRight" size={12} />}
            </span>
          ))}
        </nav>
      )}
      <div className="page-header-row">
        <div className="page-header-text">
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
          {meta && <div className="page-meta">{meta}</div>}
        </div>
        {actions && <div className="page-actions">{actions}</div>}
      </div>
    </header>
  );
}

export function Tabs({ tabs, value, onChange, label }) {
  // Arrow keys / Home / End move between tabs, as screen-reader and keyboard users expect.
  const onKeyDown = (e) => {
    const i = tabs.findIndex((t) => t.key === value);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined || !tabs.length) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length];
    onChange(t.key);
    e.currentTarget.querySelector(`[data-tab="${t.key}"]`)?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button
          key={t.key}
          data-tab={t.key}
          role="tab"
          aria-selected={value === t.key}
          tabIndex={value === t.key ? 0 : -1}
          className={`tab ${value === t.key ? 'active' : ''}`}
          onClick={() => onChange(t.key)}
        >
          {t.label}
          {t.count !== undefined && <span className="tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Card({ title, actions, children, flush, className = '' }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          {title && <h2 className="card-title">{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      <div className={flush ? '' : 'card-body'}>{children}</div>
    </section>
  );
}

export function Field({ label, children }) {
  const empty = children === '' || children === null || children === undefined;
  return (
    <div className="field-ro">
      <dt>{label}</dt>
      <dd>{empty ? <span className="muted">—</span> : children}</dd>
    </div>
  );
}

/** Filter chips with counts (used above grids). */
export function FilterChips({ options, value, onChange, label }) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.key}
          role="radio"
          aria-checked={value === o.key}
          className={`chip ${value === o.key ? 'active' : ''} ${o.tone ? `chip-${o.tone}` : ''}`}
          onClick={() => onChange(o.key)}
        >
          {o.tone && <span className="chip-dot" />}
          {o.label}
          <span className="chip-count">{o.count}</span>
        </button>
      ))}
    </div>
  );
}
