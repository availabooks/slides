import React, { useContext, useState } from 'react';
import { MeContext, NoSlidesNotice, signInHref } from '../App';
import type { ImportSource } from '../import/runImport';

type Mode = 'paste' | 'files' | 'zip' | 'import';

export default function Upload() {
  const { me } = useContext(MeContext);
  const [mode, setMode] = useState<Mode>('paste');
  const [pasteHtml, setPasteHtml] = useState('');
  const [files, setFiles] = useState<FileList | null>(null);
  const [zip, setZip] = useState<File | null>(null);
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ id: string; slug: string | null; url: string } | null>(
    null
  );
  const [importFrom, setImportFrom] = useState<'file' | 'google'>('file');
  const [importPdf, setImportPdf] = useState<File | null>(null);
  const [importPptx, setImportPptx] = useState<File | null>(null);
  const [googleUrl, setGoogleUrl] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [imported, setImported] = useState<{ notesMatched: boolean | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    setImported(null);
    try {
      let fd = new FormData();
      fd.set('mode', mode);
      let notesMatched: boolean | null = null;
      if (mode === 'import') {
        // Loaded only here: it brings pdf.js along.
        const { buildImport } = await import('../import/runImport');
        const source: ImportSource =
          importFrom === 'google'
            ? { kind: 'google', url: googleUrl }
            : { kind: 'file', pdf: importPdf, pptx: importPptx };
        const built = await buildImport(source, setStatus);
        fd = built.form;
        notesMatched = built.notesMatched;
        setStatus(`Uploading ${built.slides} slides…`);
      } else if (mode === 'paste') {
        fd.set('html', pasteHtml);
      } else if (mode === 'files') {
        if (files) {
          Array.from(files).forEach((f) => fd.append('files', f));
        }
      } else if (mode === 'zip') {
        if (zip) fd.set('zip', zip);
      }
      if (slug.trim()) {
        fd.set('slug', slug.trim().toLowerCase());
      }
      const res = await fetch('/api/upload', {
        method: 'POST',
        body: fd,
        credentials: 'include'
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(parseError(text) || `Upload failed (${res.status})`);
      }
      const data = (await res.json()) as { id: string; slug: string | null; url: string };
      setResult(data);
      if (mode === 'import') setImported({ notesMatched });
    } catch (err: any) {
      setError(err.message || 'Upload failed');
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };

  if (me && !me.authenticated) {
    return (
      <section className="stack gap-l">
        <h1 className="h1">Upload</h1>
        <p className="muted lead">
          <a href={signInHref(me)}>Sign in with your Availabooks account</a> to publish a deck.
        </p>
      </section>
    );
  }

  if (me?.authenticated && me.canPublish === false) {
    return (
      <section className="stack gap-l">
        <h1 className="h1">Upload</h1>
        <NoSlidesNotice me={me} />
      </section>
    );
  }

  return (
    <section className="stack gap-l">
      <h1 className="h1">Upload</h1>
      <p className="muted lead">
        Paste a full HTML deck, pick files that include index.html, upload a
        zip, or bring in a PowerPoint or Google Slides deck.
      </p>
      <div className="tabs">
        <button
          className={`tab ${mode === 'paste' ? 'active' : ''}`}
          type="button"
          onClick={() => setMode('paste')}
        >
          Paste
        </button>
        <button
          className={`tab ${mode === 'files' ? 'active' : ''}`}
          type="button"
          onClick={() => setMode('files')}
        >
          Files
        </button>
        <button
          className={`tab ${mode === 'zip' ? 'active' : ''}`}
          type="button"
          onClick={() => setMode('zip')}
        >
          Zip
        </button>
        <button
          className={`tab ${mode === 'import' ? 'active' : ''}`}
          type="button"
          onClick={() => setMode('import')}
        >
          PowerPoint / Google Slides
        </button>
      </div>

      <form onSubmit={onSubmit} className="stack gap-m">
        {mode === 'paste' && (
          <textarea
            className="input"
            rows={14}
            placeholder="Paste full HTML here..."
            value={pasteHtml}
            onChange={(e) => setPasteHtml(e.target.value)}
          />
        )}
        {mode === 'files' && (
          <input
            className="input"
            type="file"
            multiple
            onChange={(e) => setFiles(e.target.files)}
          />
        )}
        {mode === 'zip' && (
          <input
            className="input"
            type="file"
            accept=".zip"
            onChange={(e) => setZip(e.target.files?.[0] || null)}
          />
        )}
        {mode === 'import' && (
          <div className="stack gap-m">
            <FixedLayoutNotice />
            <div className="tabs" role="radiogroup" aria-label="Where the slides are">
              <button
                className={`tab ${importFrom === 'file' ? 'active' : ''}`}
                type="button"
                role="radio"
                aria-checked={importFrom === 'file'}
                onClick={() => setImportFrom('file')}
              >
                PowerPoint (PDF)
              </button>
              <button
                className={`tab ${importFrom === 'google' ? 'active' : ''}`}
                type="button"
                role="radio"
                aria-checked={importFrom === 'google'}
                onClick={() => setImportFrom('google')}
              >
                Google Slides link
              </button>
            </div>
            {importFrom === 'file' ? (
              <>
                <div className="stack gap-xs">
                  <label className="field-label" htmlFor="import-pdf">
                    Slides as a PDF
                  </label>
                  <input
                    id="import-pdf"
                    className="input"
                    type="file"
                    accept=".pdf,application/pdf"
                    onChange={(e) => setImportPdf(e.target.files?.[0] || null)}
                  />
                  <div className="muted small">
                    In PowerPoint, choose File → Save As (or Export) → PDF. In Google Slides, File → Download → PDF.
                  </div>
                </div>
                <div className="stack gap-xs">
                  <label className="field-label" htmlFor="import-pptx">
                    The .pptx too (optional, keeps your speaker notes)
                  </label>
                  <input
                    id="import-pptx"
                    className="input"
                    type="file"
                    accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                    onChange={(e) => setImportPptx(e.target.files?.[0] || null)}
                  />
                  <div className="muted small">Notes show up in presenter view, never to your audience.</div>
                </div>
              </>
            ) : (
              <div className="stack gap-xs">
                <label className="field-label" htmlFor="import-google">
                  Google Slides link
                </label>
                <input
                  id="import-google"
                  className="input"
                  type="url"
                  placeholder="https://docs.google.com/presentation/d/…"
                  value={googleUrl}
                  onChange={(e) => setGoogleUrl(e.target.value)}
                />
                <div className="muted small">
                  First choose Share in Google Slides and set General access to “Anyone with the link”. Your
                  speaker notes come along.
                </div>
              </div>
            )}
          </div>
        )}
        <div className="stack gap-xs">
          <label className="field-label" htmlFor="deck-slug">
            Custom URL (optional)
          </label>
          <div className="slug-field">
            <span className="slug-prefix">/d/</span>
            <input
              id="deck-slug"
              className="input"
              type="text"
              inputMode="text"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="welcome"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase())}
            />
          </div>
          <div className="muted small">
            Letters, numbers, and hyphens. Must start with a letter. Leave
            blank for a random link.
          </div>
        </div>
        <div>
          <button className="btn" type="submit" disabled={busy}>
            {busy ? (mode === 'import' ? 'Importing…' : 'Uploading…') : mode === 'import' ? 'Import' : 'Upload'}
          </button>
        </div>
        {status && (
          <p className="muted small" role="status">
            {status}
          </p>
        )}
      </form>
      {result && (
        <div className="card">
          <div className="row gap-s">
            <div>Deck uploaded:</div>
            <a href={result.url} target="_blank" rel="noreferrer">
              {result.url}
            </a>
          </div>
          {imported && (
            <p className="muted small">
              It keeps its original shape, so on phones it shows letterboxed.
              {imported.notesMatched === true ? ' Your speaker notes are in presenter view.' : ''}
              {imported.notesMatched === false
                ? " Your speaker notes couldn't be matched to the slides (the .pptx and the PDF have different slides), so they were left out."
                : ''}
            </p>
          )}
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </section>
  );
}

function parseError(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: string };
    return parsed.error || text;
  } catch {
    return text;
  }
}

/** The heads-up for imported decks: they keep their shape instead of adapting to phones. */
function FixedLayoutNotice() {
  return (
    <div className="notice" role="note">
      <strong>Heads up:</strong> PowerPoint and Google Slides decks keep their original shape. They won't adapt to
      phone screens the way decks made for the web do. On a phone they'll show smaller, with bars above and below,
      but they'll still look fine.
    </div>
  );
}
