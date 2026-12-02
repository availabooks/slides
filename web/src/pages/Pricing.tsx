import React, { useContext } from 'react';
import { Link } from 'react-router-dom';
import { getAccountHref, MeContext } from '../App';

const SLIDES_FEATURES = [
  'Publish HTML decks: paste, upload files, or a zip',
  'Bring in PowerPoint and Google Slides decks, speaker notes included',
  'Permanent public links, or a custom name like /d/your-talk/',
  'Presenter view: your notes, the next and previous slides, and a timer, in sync with the audience tab',
  'A "Follow along on your phone" QR code on the first slide',
  'My decks: rename and unpublish',
  'An agent skill and CLI, so AI assistants can publish for you'
];

const ACCOUNT_FEATURES = [
  'Notes and highlights in every book, and saved books on every device',
  'Courses, as a student or an instructor',
  'Share note sets with people or a course',
  'The AvailaBooks voice tutor in chapter practice',
  'AvailaBooks keeps your notes and courses. No Google account needed'
];

export default function Pricing() {
  const { me } = useContext(MeContext);
  const benefits = me?.benefitsUrl || 'https://app.availabooks.com/benefits';
  return (
    <section className="stack gap-l">
      <h1 className="h1">Pricing</h1>
      <p className="muted lead pricing-lead">
        Slides comes with an <strong>AvailaBooks account</strong>, for students and
        instructors alike. One price gets you Slides and everything else the account
        includes. Anyone can view a published deck, no account needed.
      </p>
      <div className="pricing-grid">
        <article className="card pricing-card pricing-card-featured stack gap-m">
          <h2 className="h2">AvailaBooks account</h2>
          <p className="pricing-price">
            $5 <span>per year</span>
          </p>
          <h3 className="pricing-section-title">Slides</h3>
          <ul className="list">
            {SLIDES_FEATURES.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <h3 className="pricing-section-title">Also included</h3>
          <ul className="list">
            {ACCOUNT_FEATURES.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <div className="pricing-actions">
            {me?.canPublish ? (
              <Link to="/upload" className="btn">
                Upload a deck
              </Link>
            ) : (
              <a href={getAccountHref(me)} className="btn">
                {me?.authenticated ? 'Upgrade to an AvailaBooks account' : 'Get an AvailaBooks account'}
              </a>
            )}
            {!me?.authenticated && me?.loginUrl ? (
              <a href={me.loginUrl} className="btn btn-secondary">
                I already have one
              </a>
            ) : null}
          </div>
          <p className="muted small">
            <a href={benefits}>Everything an AvailaBooks account includes</a>
          </p>
        </article>
      </div>
    </section>
  );
}
