import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { categories } from '../config/categories';
import { HOME_HERO } from '../config/siteContent';
import { useVenues } from '../hooks/useVenues';
import { useCity } from '../hooks/useCity';
import { realVenueCounts, venuesInCity } from '../services/venues';
import CityPicker from '../components/CityPicker';
import CityComingSoon from '../components/CityComingSoon';
import { fromText, SlotCard, TopCard } from '../components/VenueCards';
import { CardSkeleton, ErrorCard, ExamplesNote } from '../components/ui';
import { slotsLeftToday } from '../utils/booking';
import type { Venue } from '../types';

type When = 'any' | 'today' | 'tomorrow' | 'weekend';
const WHEN: [When, string][] = [
  ['any', 'Any time'],
  ['today', 'Today'],
  ['tomorrow', 'Tomorrow'],
  ['weekend', 'This weekend'],
];

const sectionStyle = { paddingTop: 48 };

export default function HomePage() {
  const navigate = useNavigate();
  const { venues: allVenues, loading, error, retry } = useVenues();
  const { city, setCity } = useCity();
  const venues = useMemo(() => venuesInCity(allVenues, city.slug), [allVenues, city.slug]);
  const counts = useMemo(() => realVenueCounts(allVenues), [allVenues]);
  const comingSoon = !loading && !error && venues.length === 0;
  const [q, setQ] = useState('');
  const [area, setArea] = useState('');
  const [when, setWhen] = useState<When>('any');

  const search = (e?: React.FormEvent) => {
    e?.preventDefault();
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (area.trim()) p.set('area', area.trim());
    if (when !== 'any') p.set('when', when);
    p.set('city', city.slug);
    navigate(`/search?${p.toString()}`);
  };

  const slots = slotsLeftToday();
  const today = slots.length ? venues.filter((v) => v.treatments.length).slice(0, 8) : [];
  const top = [...venues].sort((a, b) => b.rating - a.rating).slice(0, 10);
  const hasExamples = !loading && [...today, ...top].some((v) => v.example);

  return (
    <>
      <section className="wrap" style={{ paddingTop: 20 }}>
        <div className="home-hero">
          <div className="circle-deco home-hero-deco" />
          <div className="home-hero-main">
            <h1 className="h-hero" style={{ position: 'relative', maxWidth: 760 }}>
              {HOME_HERO.h1}
            </h1>
            <p style={{ position: 'relative', margin: 0, fontSize: 19, maxWidth: 520, lineHeight: 1.45, color: 'var(--teal-soft)' }}>
              {HOME_HERO.intro}
            </p>
            <form onSubmit={search} style={{ position: 'relative', background: '#fff', borderRadius: 20, padding: 8, display: 'flex', flexWrap: 'wrap', gap: 8, maxWidth: 820 }}>
              <input className="input h56" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Treatment or venue" style={{ flex: '2 1 220px', width: 'auto', border: 0, borderRadius: 14, padding: '0 18px' }} />
              <CityPicker value={city.slug} onChange={setCity} counts={loading ? undefined : counts} />
              <input className="input h56" value={area} onChange={(e) => setArea(e.target.value)} placeholder="Area" list="home-areas" style={{ flex: '1 1 140px', width: 'auto', border: 0, borderRadius: 14, padding: '0 18px' }} />
              <datalist id="home-areas">
                {city.areas.map((a) => <option key={a} value={a} />)}
              </datalist>
              <button className="btn btn-ink h56" style={{ flex: '1 0 auto', padding: '0 28px' }}>
                Find a slot
              </button>
            </form>
            <div style={{ position: 'relative', display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: -12 }}>
              {WHEN.map(([id, label]) => {
                const on = when === id;
                return (
                  <button
                    key={id}
                    onClick={() => setWhen(id)}
                    style={{ border: `1px solid ${on ? '#fff' : 'rgba(255,255,255,.45)'}`, background: on ? '#fff' : 'transparent', color: on ? 'var(--ink)' : '#fff', borderRadius: 999, padding: '9px 16px', fontSize: 14, fontWeight: 600 }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          {!error && <NextSlots venues={venues} loading={loading} slots={slots} cityName={city.name} citySlug={city.slug} />}
        </div>
      </section>

      <section className="wrap" style={{ paddingTop: 40 }}>
        <div className="hscroll home-row home-cats">
          {categories.map((c) => (
            <button key={c.id} className="home-cat" onClick={() => navigate(`/c/${c.id}`)}>
              <img src={c.image} alt="" />
              <span>{c.name}</span>
            </button>
          ))}
        </div>
      </section>

      {error ? (
        <section className="wrap" style={sectionStyle}>
          <ErrorCard title="We couldn't load venues" text="Check your connection and try again." onRetry={retry} />
        </section>
      ) : comingSoon ? (
        <section className="wrap" style={{ ...sectionStyle, paddingBottom: 64 }}>
          <CityComingSoon city={city} />
        </section>
      ) : (
        <>
          {hasExamples && (
            <div className="wrap home-examples" style={{ paddingTop: 40 }}>
              <ExamplesNote />
            </div>
          )}
          {(loading || today.length > 0) && (
            <section className="wrap" style={hasExamples ? { paddingTop: 28 } : sectionStyle}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 18 }}>
                <h2 className="h-section">Available today</h2>
                <button className="btn-text" onClick={() => navigate(`/search?when=today&city=${city.slug}`)}>
                  See all
                </button>
              </div>
              <div className="hscroll home-row eq-cards">
                {loading
                  ? [0, 1, 2, 3].map((i) => <CardSkeleton key={i} width={290} imgHeight={160} />)
                  : today.map((v) => <SlotCard key={v.id} venue={v} width={290} imgHeight={160} heart={false} />)}
              </div>
            </section>
          )}

          <section className="wrap" style={{ paddingTop: 40, paddingBottom: 80 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 18 }}>
              <h2 className="h-section">Top rated in {city.name}</h2>
              <button className="btn-text" onClick={() => navigate(`/search?sort=rating&city=${city.slug}`)}>
                See all
              </button>
            </div>
            <div className="hscroll home-row">
              {loading
                ? [0, 1, 2, 3].map((i) => <CardSkeleton key={i} width={260} imgHeight={260} />)
                : top.map((v) => (
                    <div key={v.id} className="home-top-item">
                      <TopCard venue={v} />
                    </div>
                  ))}
            </div>
          </section>
        </>
      )}

      <section className="wrap" style={{ paddingBottom: 32 }}>
        <Link to="/for-business" className="biz-teaser">
          <span>
            <strong>Own a salon, spa or barbershop?</strong> List it on Primpy — free to list, no new-client premium.
          </span>
          <span className="biz-teaser-cta" aria-hidden="true">For business →</span>
        </Link>
      </section>

      <section className="wrap" style={{ paddingBottom: 80 }}>
        <div style={{ background: 'var(--amber)', borderRadius: 28, padding: 'clamp(24px,5vw,48px)', display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px' }}>
            <h2 className="display" style={{ fontWeight: 800, fontSize: 'clamp(28px,4vw,44px)', letterSpacing: '-.03em', lineHeight: 1, margin: 0 }}>
              Give someone a glow-up
            </h2>
            <p style={{ margin: '10px 0 0', fontSize: 16, color: '#3d2c00' }}>
              Digital gift cards, delivered by email. Usable at any Primpy venue.
            </p>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <button className="btn btn-ink h52 btn-bold" onClick={() => navigate('/gift')}>
              Buy a gift card
            </button>
            <button className="btn h52" style={{ border: '1px solid var(--ink)', background: 'transparent' }} onClick={() => navigate('/help')}>
              Help &amp; policies
            </button>
          </div>
        </div>
      </section>
    </>
  );
}

/** Desktop-only card in the hero's empty right half: a few venues with their next free time. */
function NextSlots({ venues, loading, slots, cityName, citySlug }: { venues: Venue[]; loading: boolean; slots: string[]; cityName: string; citySlug: string }) {
  const navigate = useNavigate();
  const list = venues.filter((v) => v.treatments.length).sort((a, b) => b.rating - a.rating).slice(0, 3);
  if (!loading && list.length === 0) return null;
  const hasTimes = slots.length > 0;
  return (
    <aside className="next-slots" aria-label={hasTimes ? 'Next free slots' : 'Popular venues'}>
      <div className="next-slots-head">
        <span className="next-slots-title">{hasTimes ? 'Next free slots' : 'Book ahead'}</span>
        <span className="next-slots-sub">{hasTimes ? `Today in ${cityName}` : `Popular in ${cityName}`}</span>
      </div>
      {loading
        ? [0, 1, 2].map((i) => (
            <div key={i} className="next-slot">
              <div className="sk" style={{ width: 52, height: 52, borderRadius: 14, flex: '0 0 auto' }} />
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="sk" style={{ height: 14, width: '70%' }} />
                <div className="sk-2" style={{ height: 11, width: '50%' }} />
              </div>
            </div>
          ))
        : list.map((v) => (
            <button key={v.id} className="next-slot" onClick={() => navigate(`/venue/${v.id}`)}>
              <img src={v.image} alt="" />
              <span className="next-slot-text">
                <span className="next-slot-name">{v.name}</span>
                <span className="next-slot-meta">
                  {v.area} · from {fromText(v)}
                </span>
              </span>
              <span className="next-slot-time">{hasTimes && !v.example ? slots[0] : '→'}</span>
            </button>
          ))}
      <button className="next-slots-all" onClick={() => navigate(hasTimes ? `/search?when=today&city=${citySlug}` : `/search?city=${citySlug}`)}>
        See all availability →
      </button>
    </aside>
  );
}
