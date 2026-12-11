import { useState } from 'react';
import type { City } from '../config/cities';
import { isEmail, suggestVenue } from '../services/supply';

/**
 * Empty state for a city with no venues yet: "Primpy is coming to {city}" plus a short
 * "tell us your favourite salon" form (writes a create-only `venue_suggestions` doc).
 */
export default function CityComingSoon({ city, compact = false }: { city: City; compact?: boolean }) {
  const [venueName, setVenueName] = useState('');
  const [area, setArea] = useState('');
  const [link, setLink] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (venueName.trim().length < 2) return setError('Tell us the salon’s name.');
    if (email.trim() && !isEmail(email.trim())) return setError('That email doesn’t look right.');
    setBusy(true);
    setError('');
    try {
      await suggestVenue({ citySlug: city.slug, venueName, area, link, email: email.trim() });
      setSent(true);
    } catch {
      setError('We couldn’t send that just now. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={`coming-soon card${compact ? ' coming-soon-compact' : ''}`} aria-labelledby={`coming-${city.slug}`}>
      <div className="coming-soon-copy">
        <div className="eyebrow">Coming soon</div>
        <h2 id={`coming-${city.slug}`} className="h-section">
          Primpy is coming to {city.name}
        </h2>
        <p className="muted">
          We’re signing up the best salons, barbers and spas in {city.name} now. Tell us your favourite and we’ll ask them to join.
        </p>
      </div>
      {sent ? (
        <div className="banner-teal coming-soon-done" role="status">
          Thank you! We’ll get in touch with {venueName.trim()}.{email.trim() ? ' We’ll email you when they’re bookable.' : ''}
        </div>
      ) : (
        <form className="coming-soon-form" onSubmit={submit} noValidate>
          <label className="field">
            Salon or venue name
            <input className="input h50" value={venueName} maxLength={120} onChange={(e) => { setVenueName(e.target.value); setError(''); }} placeholder="e.g. Nail Haus" />
          </label>
          <label className="field">
            Area (optional)
            <input className="input h50" value={area} maxLength={100} list={`areas-${city.slug}`} onChange={(e) => setArea(e.target.value)} placeholder={city.areas[0]} />
            <datalist id={`areas-${city.slug}`}>
              {city.areas.map((a) => <option key={a} value={a} />)}
            </datalist>
          </label>
          <label className="field">
            Website or Instagram (optional)
            <input className="input h50" value={link} maxLength={300} onChange={(e) => setLink(e.target.value)} placeholder="instagram.com/…" />
          </label>
          <label className="field">
            Your email (optional — we’ll tell you when they’re on Primpy)
            <input className="input h50" type="email" autoComplete="email" value={email} maxLength={254} onChange={(e) => { setEmail(e.target.value); setError(''); }} />
          </label>
          {error && <div className="err" role="alert">{error}</div>}
          <button className="btn btn-teal h50 btn-bold" disabled={busy}>
            {busy ? 'Sending…' : 'Suggest this venue'}
          </button>
        </form>
      )}
    </section>
  );
}
