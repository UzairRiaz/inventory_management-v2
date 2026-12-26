import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { createApi } from '../api';

const SESSION_KEY = 'inventory.session';
const AuthContext = createContext(null);

function readSession() {
  try {
    const session = JSON.parse(window.localStorage.getItem(SESSION_KEY));
    return session?.token && session?.user ? session : null;
  } catch (_error) {
    return null;
  }
}

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState(readSession);
  const [sessionEnded, setSessionEnded] = useState(false);

  const signIn = useCallback(
    (token, user) => {
      const next = { token, user };
      window.localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      queryClient.clear();
      setSessionEnded(false);
      setSession(next);
    },
    [queryClient]
  );

  const signOut = useCallback(() => {
    window.localStorage.removeItem(SESSION_KEY);
    // The next person on this phone must not see this one's data.
    queryClient.clear();
    setSession(null);
  }, [queryClient]);

  const value = useMemo(() => {
    const token = session?.token || null;
    const user = session?.user || null;
    const onSessionEnded = () => {
      // Ignore late replies that belong to an earlier login.
      if (readSession()?.token !== token) return;
      setSessionEnded(true);
      signOut();
    };
    return {
      token,
      user,
      canManage: user?.role === 'admin' || user?.role === 'manager',
      isAdmin: user?.role === 'admin',
      api: createApi(token, onSessionEnded),
      sessionEnded,
      signIn,
      signOut,
    };
  }, [session, sessionEnded, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
