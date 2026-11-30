import { createContext, useCallback, useContext, useState } from 'react';
import { IconAlert, IconBan, IconButterfly, IconCheck, IconFlask, IconInfo, IconPause, IconShield } from './Icons.jsx';

export function Button({ loading, children, className = '', ...props }) {
  return (
    <button className={`btn ${className}`} disabled={loading || props.disabled} {...props}>
      {loading && <span className="spinner" />}
      {children}
    </button>
  );
}

const CLASS_META = {
  ALLOW_REVIEW: { cls: 'ok', label: 'Eligible for review', Icon: IconCheck },
  HOLD: { cls: 'hold', label: 'On hold', Icon: IconPause },
  EXCLUDE: { cls: 'excl', label: 'Excluded', Icon: IconBan },
};
export function ClassificationPill({ value }) {
  const m = CLASS_META[value] || { cls: 'neutral', label: value, Icon: IconInfo };
  return (
    <span className={`pill ${m.cls}`}>
      <m.Icon /> {m.label}
    </span>
  );
}

const REVIEW_META = {
  pending: ['neutral', 'Pending review'],
  approved: ['ok', 'Approved'],
  rejected: ['excl', 'Rejected'],
  dismissed: ['neutral', 'Dismissed'],
};
export function ReviewPill({ value }) {
  const [cls, label] = REVIEW_META[value] || ['neutral', value];
  return <span className={`pill ${cls}`}>{label}</span>;
}

export function SyntheticPill() {
  return (
    <span className="pill syn" title="Fictional content for demo and testing — not a real person or lead">
      <IconFlask /> SYNTHETIC
    </span>
  );
}

export function SafetyPill({ flags = [] }) {
  if (flags.length === 0) {
    return (
      <span className="pill ok">
        <IconShield /> Safety checks passed
      </span>
    );
  }
  return (
    <span className="pill hold" title={flags.join(', ')}>
      <IconAlert /> {flags.length} safety flag{flags.length > 1 ? 's' : ''}
    </span>
  );
}

export function SourceTag({ source }) {
  return (
    <span className="source-tag">
      {source === 'bluesky' ? <IconButterfly style={{ color: '#1185fe' }} /> : <IconFlask style={{ color: 'var(--syn)' }} />}
      {source === 'bluesky' ? 'Bluesky' : 'Synthetic dataset'}
    </span>
  );
}

export function Notice({ kind = 'info', children }) {
  const Icon = kind === 'danger' || kind === 'warn' ? IconAlert : kind === 'ok' ? IconShield : IconInfo;
  return (
    <div className={`notice ${kind}`} role={kind === 'danger' ? 'alert' : undefined}>
      <Icon />
      <div>{children}</div>
    </div>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

export function ErrorNote({ error }) {
  if (!error) return null;
  return <Notice kind="danger">{error.message || 'Something went wrong.'}</Notice>;
}

const ToastCtx = createContext(() => {});
export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const show = useCallback((message, kind = 'info') => {
    setToast({ message, kind, id: Date.now() });
    setTimeout(() => setToast((t) => (t && Date.now() - t.id >= 3500 ? null : t)), 3600);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast && (
        <div className={`toast ${toast.kind === 'error' ? 'error' : ''}`} role="status">
          {toast.message}
        </div>
      )}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
