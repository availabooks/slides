import React from 'react';
import { Link } from 'react-router-dom';

/** Any address the site doesn't know. The Worker sends the same message (with a 404) for unknown paths and decks. */
export default function NotFound() {
  return (
    <section className="not-found stack gap-m">
      <h1 className="h1">Sorry, this page can't be found</h1>
      <p className="muted lead">
        It may have been moved or deleted, or you may have the wrong address.
      </p>
      <p>
        <Link to="/" className="btn">
          Go to Slides
        </Link>
      </p>
    </section>
  );
}
