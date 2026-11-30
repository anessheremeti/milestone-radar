import { useCallback, useEffect, useState } from 'react';
import { Layout, NAV } from './components/Layout.jsx';
import { Analytics } from './features/analytics/Analytics.jsx';
import { Overview } from './features/dashboard/Overview.jsx';
import { Discovery } from './features/discovery/Discovery.jsx';
import { Monitoring } from './features/monitoring/Monitoring.jsx';
import { ReviewQueue } from './features/review/ReviewQueue.jsx';
import { Login } from './pages/Login.jsx';
import { Settings } from './pages/Settings.jsx';
import { api, session } from './services/api.js';

const routeFromHash = () => {
  const r = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return NAV.some((n) => n.id === r) ? r : 'overview';
};

export function App() {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);
  const [route, setRoute] = useState(routeFromHash());
  const [status, setStatus] = useState(null);

  const logout = useCallback(() => {
    session.clear();
    setUser(null);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', onHash);
    window.addEventListener('amanet:logout', logout);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('amanet:logout', logout);
    };
  }, [logout]);

  useEffect(() => {
    if (!session.get()) return setBooting(false);
    api
      .me()
      .then((r) => setUser(r.user))
      .catch(() => session.clear())
      .finally(() => setBooting(false));
  }, []);

  useEffect(() => {
    if (user) api.integrations().then(setStatus).catch(() => {});
  }, [user]);

  const navigate = (id) => {
    window.location.hash = `/${id}`;
  };

  if (booting) return null;
  if (!user) return <Login onLogin={setUser} />;

  const pages = {
    overview: <Overview onNavigate={navigate} />,
    analytics: <Analytics onNavigate={navigate} />,
    discovery: <Discovery user={user} status={status} onNavigate={navigate} />,
    monitoring: <Monitoring user={user} onNavigate={navigate} />,
    review: <ReviewQueue user={user} status={status} />,
    settings: <Settings user={user} status={status} />,
  };

  return (
    <Layout route={route} onNavigate={navigate} user={user} status={status} onLogout={logout}>
      {pages[route]}
    </Layout>
  );
}
