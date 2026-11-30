import { ROLE_LABELS } from '../utils/format.js';
import { IconChart, IconClock, IconLock, IconLogout, IconOverview, IconQueue, IconSearch, IconSettings } from './Icons.jsx';

export const NAV = [
  { id: 'overview', label: 'Overview', Icon: IconOverview },
  { id: 'analytics', label: 'Analytics', Icon: IconChart },
  { id: 'discovery', label: 'Discovery', Icon: IconSearch },
  { id: 'monitoring', label: 'Monitoring', Icon: IconClock },
  { id: 'review', label: 'Review queue', Icon: IconQueue },
  { id: 'settings', label: 'Settings', Icon: IconSettings },
];

export function Layout({ route, onNavigate, user, status, onLogout, children }) {
  const synthetic = status?.dataMode !== 'bluesky';
  const initials = (user.display_name || user.email || '?').split(/\s+/).map((s) => s[0]).join('').slice(0, 2).toUpperCase();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-name">AMANET</div>
            <div className="brand-sub">Life-event discovery</div>
          </div>
        </div>
        <nav className="stack" style={{ gap: 2 }} aria-label="Main">
          {NAV.map(({ id, label, Icon }) => (
            <button key={id} className={`nav-item ${route === id ? 'active' : ''}`} onClick={() => onNavigate(id)} aria-current={route === id ? 'page' : undefined}>
              <Icon className="nav-icon" />
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="user-chip">
            <div className="avatar">{initials}</div>
            <div>
              <div className="user-name">{user.display_name || user.email}</div>
              <div className="user-role">{ROLE_LABELS[user.role]}</div>
            </div>
          </div>
          <button className="nav-item" onClick={onLogout}>
            <IconLogout className="nav-icon" /> Sign out
          </button>
        </div>
      </aside>
      <div className="main">
        <div className={`banner ${synthetic ? 'synthetic' : 'live'}`} role="note">
          {synthetic ? (
            <span>
              <b>Synthetic data mode.</b> All posts are fictional and are not real Bluesky users or leads.
            </span>
          ) : status?.liveSource?.testMode ? (
            <span>
              <b>Live technical test: real Bluesky posts.</b> For integration testing only. Small runs, data expires within 24 h, message drafting disabled. Do not contact anyone.
            </span>
          ) : (
            <span>
              <b>Live source: Bluesky.</b> Approval ref recorded. Process only within the approved purpose.
            </span>
          )}
          <span className="sep">•</span>
          <span className="row" style={{ gap: 6 }}>
            <IconLock width={14} height={14} /> Outbound messaging is disabled. Drafts are never sent.
          </span>
        </div>
        <main className="page">{children}</main>
      </div>
    </div>
  );
}
