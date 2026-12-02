import React, { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import Nav from './components/Nav';

export type Me = {
  authenticated: boolean;
  user: { id: string; email: string; name: string } | null;
  /** Availabooks sign-in, returning here afterward. */
  loginUrl?: string;
};

/** Where to send someone to sign in. `/sign-in` redirects to Availabooks sign-in too. */
export function signInHref(me: Me | null): string {
  return me?.loginUrl || '/sign-in';
}

export const MeContext = React.createContext<{
  me: Me | null;
  refresh: () => Promise<void>;
}>({
  me: null,
  refresh: async () => {}
});

export default function App() {
  const [me, setMe] = useState<Me | null>(null);
  const refresh = async () => {
    try {
      const res = await fetch('/api/me', { credentials: 'include' });
      const data = (await res.json()) as Me;
      if (!res.ok && !('authenticated' in data)) throw new Error('me failed');
      setMe(data);
    } catch {
      setMe({ authenticated: false, user: null });
    }
  };
  useEffect(() => {
    void refresh();
  }, []);

  return (
    <MeContext.Provider value={{ me, refresh }}>
      <div className="index-boxnbt">
        <Nav />
        <main className="post-body">
          <Outlet />
        </main>
      </div>
    </MeContext.Provider>
  );
}
