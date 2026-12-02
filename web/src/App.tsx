import React, { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import Nav from './components/Nav';

export type Me = {
  authenticated: boolean;
  user: { id: string; email: string; name: string } | null;
  /** Availabooks sign-in, returning here afterward. */
  loginUrl?: string;
  /** False when signed in with an account that doesn't include Slides (it comes with an AvailaBooks account). */
  canPublish?: boolean;
  /** The app's page on what an account includes. */
  benefitsUrl?: string;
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

/** Shown to someone signed in with an account that doesn't include Slides. */
export function NoSlidesNotice({ me }: { me: Me }) {
  return (
    <p className="muted lead">
      Slides comes with an AvailaBooks account ($5 a year), for students and instructors alike.
      {me.user?.email ? ` ${me.user.email} doesn't include it.` : ''}{' '}
      <a href={me.benefitsUrl || 'https://app.availabooks.com/benefits'}>See what an account includes</a>.
    </p>
  );
}
