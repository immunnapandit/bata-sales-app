import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { config } from '../config';
import { api } from '../api';
import { getDemoUser, setDemoUser } from './demoSession';

const AuthContext = createContext(null);

const nameFromEmail = (email) =>
  email
    .split('@')[0]
    .split(/[._-]/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');

export function AuthProvider({ children }) {
  const [user, setUser] = useState(config.demoMode ? getDemoUser() : null);
  const [status, setStatus] = useState(config.demoMode ? 'ready' : 'loading'); // loading | ready | error
  const [error, setError] = useState(null);

  const loadMe = useCallback(async () => {
    setStatus('loading');
    try {
      const me = await api.me();
      setUser(me ? { email: me.email, name: me.name && me.name !== me.email ? me.name : nameFromEmail(me.email) } : null);
      setError(null);
      setStatus('ready');
    } catch (e) {
      setError(e);
      setStatus(e.status === 401 ? 'ready' : 'error');
    }
  }, []);

  useEffect(() => {
    if (!config.demoMode) loadMe();
  }, [loadMe]);

  const demoLogin = useCallback((email) => {
    const u = { email: email.trim().toLowerCase(), name: nameFromEmail(email.trim()) };
    setDemoUser(u);
    setUser(u);
  }, []);

  const logout = useCallback(() => {
    if (config.demoMode) {
      setDemoUser(null);
      setUser(null);
      return;
    }
    if (config.authMode === 'easyauth') window.location.assign('/.auth/logout?post_logout_redirect_uri=/');
  }, []);

  const value = useMemo(
    () => ({ user, status, error, retry: loadMe, demoLogin, logout, canLogout: config.demoMode || config.authMode === 'easyauth' }),
    [user, status, error, loadMe, demoLogin, logout]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
