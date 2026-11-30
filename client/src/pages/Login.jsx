import { useEffect, useState } from 'react';
import { IconEye, IconLock, IconShield, IconUser } from '../components/Icons.jsx';
import { Button, ErrorNote, Notice } from '../components/ui.jsx';
import { api, session } from '../services/api.js';
import { ROLE_LABELS } from '../utils/format.js';

const PRINCIPLES = [
  [IconShield, 'Sensitive situations are excluded by hard safety gates. They never become opportunities.'],
  [IconEye, 'A person reviews every candidate. Nothing is contacted automatically.'],
  [IconLock, 'Minimal data, short retention, full audit trail.'],
];

export function Login({ onLogin }) {
  const [cfg, setCfg] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.authConfig().then(setCfg).catch(setError);
  }, []);

  async function finish(sess) {
    session.set(sess);
    const { user } = await api.me();
    onLogin(user);
  }

  async function demo(id) {
    setError(null);
    try {
      await finish({ access_token: `dev:${id}` });
    } catch (e) {
      setError(e);
    }
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await finish(await api.login(email, password));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <section className="login-art">
        <div className="brand" style={{ padding: 0 }}>
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-name">AMANET</div>
            <div className="brand-sub">Life-event discovery</div>
          </div>
        </div>
        <div>
          <h1>Meaningful conversations, handled with care.</h1>
          <p>Find public conversations about life milestones like a first home, a wedding or a new business. AI helps triage them, and every decision is made by a person.</p>
          <div className="principles">
            {PRINCIPLES.map(([Icon, text]) => (
              <div className="principle" key={text}>
                <Icon />
                <span>{text}</span>
              </div>
            ))}
          </div>
        </div>
        <p className="tiny" style={{ color: '#8aa3ba' }}>Internal tool for authorised AMANET staff. All access is logged.</p>
      </section>

      <section className="login-form">
        <div className="login-card">
          <div>
            <h2 style={{ fontSize: 22 }}>Sign in</h2>
            <p className="muted" style={{ marginTop: 4 }}>
              {cfg?.mode === 'dev' ? 'Development mode: choose a demo account.' : 'Use your AMANET staff account.'}
            </p>
          </div>
          <ErrorNote error={error} />

          {cfg?.mode === 'dev' && (
            <>
              <div className="stack">
                {cfg.demoUsers.map((u) => (
                  <button key={u.id} className="demo-user" onClick={() => demo(u.id)}>
                    <div className="avatar" style={{ background: 'var(--accent-soft)', color: '#0b5f59' }}>
                      <IconUser width={16} height={16} />
                    </div>
                    <div>
                      <div style={{ fontWeight: 650 }}>{u.display_name}</div>
                      <div className="small muted">{ROLE_LABELS[u.role]}</div>
                    </div>
                  </button>
                ))}
              </div>
              <Notice kind="warn">Demo accounts only work in synthetic mode and are refused in production.</Notice>
            </>
          )}

          {cfg?.mode === 'supabase' && (
            <form className="stack" onSubmit={submit}>
              <label className="label">
                Work email
                <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
              <label className="label">
                Password
                <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <Button className="primary" loading={busy} type="submit">
                Sign in
              </Button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
