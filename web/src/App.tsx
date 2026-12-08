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
  /** The Availabooks app, e.g. https://app.availabooks.com. */
  appOrigin?: string;
};

const DEFAULT_APP_ORIGIN = 'https://app.availabooks.com';

/**
 * Where to get an AvailaBooks account ($5 a year, includes Slides). Signed out: the app's sign-up for an
 * AvailaBooks account (no Google/Teather), coming back to Upload. Signed in with an account without Slides (a free
 * Google account, or unpaid): the app's account page, which has "Switch to an AvailaBooks account" and payment.
 */
export function getAccountHref(me: Me | null): string {
  const app = me?.appOrigin || DEFAULT_APP_ORIGIN;
  if (me?.authenticated) return `${app}/account`;
  const back = `${window.location.origin}/upload`;
  return `${app}/login?create=availabooks&next=${encodeURIComponent(back)}`;
}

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
    } catch (err) {
      console.error('Could not load /api/me; showing signed out', err);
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
      <a href={getAccountHref(me)}>Get an AvailaBooks account</a> or{' '}
      <a href={me.benefitsUrl || `${DEFAULT_APP_ORIGIN}/benefits`}>see what it includes</a>.
    </p>
  );
}
