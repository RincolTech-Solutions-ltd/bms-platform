import { Link, createLazyRoute } from '@tanstack/react-router';

// The member self-service area (chapter 11). It is not built yet, so the page says so and leads back, and promises nothing (issue #1515): on
// a shop's address it names no loan and no savings. Its screens arrive with the member portal epic; it is a chunk of its own from the start.

export function MemberHome() {
  return (
    <main className="card auth-card stack">
      <h1>Member area</h1>
      <p>This page is not open yet. For anything about your account, ask the staff of the business.</p>
      <p>
        <Link to="/" className="btn btn-lg btn-block">Back to the first page</Link>
      </p>
    </main>
  );
}

export const Route = createLazyRoute('/member')({ component: MemberHome });
