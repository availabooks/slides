import React, { useContext } from 'react';
import { Link } from 'react-router-dom';
import { MeContext, signInHref } from '../App';

export default function Pricing() {
  const { me } = useContext(MeContext);
  return (
    <section className="stack gap-l">
      <h1 className="h1">Pricing</h1>
      <p className="muted lead">
        Slides comes with an AvailaBooks account ($5 a year), the same one you
        use at app.availabooks.com, for students and instructors alike. Anyone
        can view a published deck.
      </p>
      <div className="pricing-grid">
        <article className="card pricing-card pricing-card-featured">
          <h2 className="h2">AvailaBooks account</h2>
          <p className="muted">$5 a year. Slides is included.</p>
          <ul className="list">
            <li>Paste HTML, upload files, or a zip</li>
            <li>Permanent public links that never expire</li>
            <li>Custom names like /d/welcome/</li>
            <li>My decks list and unpublish</li>
          </ul>
          {me?.authenticated ? (
            <Link to="/upload" className="btn">
              Upload a deck
            </Link>
          ) : (
            <a href={signInHref(me)} className="btn">
              Sign in with Availabooks
            </a>
          )}
          <p className="muted small">
            <a href={me?.benefitsUrl || 'https://app.availabooks.com/benefits'}>
              Everything an AvailaBooks account includes
            </a>
          </p>
        </article>
      </div>
    </section>
  );
}
