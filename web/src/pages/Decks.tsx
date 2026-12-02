import React, { useContext, useEffect, useState } from 'react';
import { MeContext, NoSlidesNotice, signInHref } from '../App';

type Deck = {
  id: string;
  slug: string | null;
  url: string;
  title: string | null;
  createdAt: string;
};

export default function Decks() {
  const { me } = useContext(MeContext);
  const [decks, setDecks] = useState<Deck[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const res = await fetch('/api/decks', { credentials: 'include' });
      if (!res.ok) throw new Error(await res.text());
      const data = (await res.json()) as Deck[];
      setDecks(data);
    } catch (err: any) {
      setError(err.message || 'Failed to load');
    }
  };

  useEffect(() => {
    if (me?.authenticated && me.canPublish !== false) void load();
  }, [me?.authenticated, me?.canPublish]);

  const unpublish = async (id: string) => {
    if (!confirm('Unpublish this deck? This deletes the files.')) return;
    const res = await fetch(`/api/decks/${id}`, {
      method: 'DELETE',
      credentials: 'include'
    });
    if (!res.ok) {
      alert(await res.text());
      return;
    }
    await load();
  };

  if (!me?.authenticated) {
    return (
      <section className="stack gap-l">
        <h1 className="h1">My decks</h1>
        <div className="muted">
          <a href={signInHref(me)}>Sign in with your Availabooks account</a> to see your deck library.
        </div>
      </section>
    );
  }

  if (me.canPublish === false) {
    return (
      <section className="stack gap-l">
        <h1 className="h1">My decks</h1>
        <NoSlidesNotice me={me} />
      </section>
    );
  }

  return (
    <section className="stack gap-l">
      <h1 className="h1">My decks</h1>
      {error && <div className="error">{error}</div>}
      {decks === null ? (
        <div className="muted">Loading…</div>
      ) : decks.length === 0 ? (
        <div className="muted">No decks yet.</div>
      ) : (
        <ul className="deck-list">
          {decks.map((d) => (
            <li key={d.id} className="deck-item">
              <DeckRow deck={d} onSaved={load} onUnpublish={unpublish} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function DeckRow({
  deck,
  onSaved,
  onUnpublish
}: {
  deck: Deck;
  onSaved: () => Promise<void>;
  onUnpublish: (id: string) => Promise<void>;
}) {
  const [slug, setSlug] = useState(deck.slug ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSlug(deck.slug ?? '');
  }, [deck.slug]);

  const saveSlug = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/decks/${deck.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ slug: slug.trim() || null })
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(parseError(text));
      }
      await onSaved();
    } catch (err: any) {
      setError(err.message || 'Could not save URL');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="stack gap-xs deck-item-main">
        <a href={deck.url} target="_blank" rel="noreferrer">
          {deck.title || deck.slug || deck.id}
        </a>
        <div className="muted small">{deck.url}</div>
        <div className="muted small">{new Date(deck.createdAt).toLocaleString()}</div>
        <form className="slug-edit" onSubmit={saveSlug}>
          <label className="field-label" htmlFor={`slug-${deck.id}`}>
            Custom URL
          </label>
          <div className="slug-field">
            <span className="slug-prefix">/d/</span>
            <input
              id={`slug-${deck.id}`}
              className="input"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
              placeholder="welcome"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
            <button className="btn btn-secondary" type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
          {error && <div className="error">{error}</div>}
        </form>
      </div>
      <div className="deck-actions">
        <button
          className="btn"
          onClick={() => present(deck.url)}
          type="button"
          title="Opens presenter view in a new tab and the slideshow in this one"
        >
          Present
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => onUnpublish(deck.id)}
          type="button"
        >
          Unpublish
        </button>
      </div>
    </>
  );
}

/**
 * Starts a talk: presenter view opens in a new tab, and this tab becomes the slideshow (drag it to the
 * projector). Browsers allow only one new tab per click, so this tab is reused for the second view.
 * The two stay on the same slide.
 */
function present(deckUrl: string) {
  const deck = new URL(deckUrl, location.origin);
  const presenter = new URL(deck);
  presenter.search = '?presenter=1';
  presenter.hash = '#1';
  const win = window.open(presenter.href, `slides-host-presenter:${deck.pathname}`);
  if (win) {
    deck.hash = '#1';
    window.location.assign(deck.href);
  } else {
    // New tabs blocked: show presenter view here; its "Open slideshow" button opens the audience tab.
    window.location.assign(presenter.href);
  }
}

function parseError(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: string };
    return parsed.error || text;
  } catch {
    return text;
  }
}
