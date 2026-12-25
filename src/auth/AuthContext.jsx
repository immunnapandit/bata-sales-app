import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { config } from '../config';
import { api } from '../api';

// Sign-in itself is done by Azure App Service authentication before the app loads.
// Here we only ask the server who the signed-in user is.
const AuthContext = createContext(null);

const nameFromEmail = (email) =>
  email
    .split('@')[0]
    .split(/[._-]/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | ready | error
  const [error, setError] = useState(null);

  const loadMe = useCallback(async () => {
    setStatus('loading');
    try {
      const me = await api.me();
      setUser(
        me
          ? {
              email: me.email,
              name: me.name && me.name !== me.email ? me.name : nameFromEmail(me.email),
              orderScope: me.orderScope ?? 'uploads',
              bufferScope: me.bufferScope ?? 'user',
              inventoryCheck: me.inventoryCheck ?? 'warn',
            }
          : null
      );
      setError(null);
      setStatus('ready');
    } catch (e) {
      setError(e);
      setStatus(e.status === 401 ? 'ready' : 'error');
    }
  }, []);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  const logout = useCallback(() => {
    if (config.authMode === 'easyauth') window.location.assign('/.auth/logout?post_logout_redirect_uri=/');
  }, []);

  const value = useMemo(
    () => ({ user, status, error, retry: loadMe, logout, canLogout: config.authMode === 'easyauth' }),
    [user, status, error, loadMe, logout]
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
