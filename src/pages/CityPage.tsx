import { useEffect, useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { cityBySlug } from '../config/cities';
import { categories } from '../config/categories';
import { cityLanding, PAGE_SEO } from '../config/siteContent';
import { useVenues } from '../hooks/useVenues';
import { rememberCity } from '../hooks/useCity';
import { usePageMeta } from '../hooks/usePageMeta';
import { realVenueCounts, venuesInCity } from '../services/venues';
import { SlotCard } from '../components/VenueCards';
import { CardSkeleton, ErrorCard, ExamplesNote } from '../components/ui';
import CityPicker from '../components/CityPicker';
import CityComingSoon from '../components/CityComingSoon';
import NotFoundPage from './NotFoundPage';

/** `/city/:slug` — SEO-friendly city landing: categories, top venues, or "coming soon". */
export default function CityPage() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const city = cityBySlug(slug);
  const { venues: all, loading, error, retry } = useVenues();
  const venues = useMemo(() => (city ? venuesInCity(all, city.slug).sort((a, b) => b.rating - a.rating) : []), [all, city]);
  const counts = useMemo(() => realVenueCounts(all), [all]);
  const seo = city ? PAGE_SEO[`/city/${city.slug}`] : undefined;
  usePageMeta(seo?.title, seo?.description);

  // Landing on a city page makes it the browsing city everywhere else too.
  useEffect(() => {
    if (city) rememberCity(city.slug);
  }, [city]);

  if (!city) return <NotFoundPage />;
  const copy = cityLanding(city.name);
  const catCount = (id: string) => venues.filter((v) => v.categories.includes(id)).length;

  return (
    <>
      <section className="wrap" style={{ paddingTop: 20 }}>
        <div className="home-hero city-hero">
          <div className="circle-deco home-hero-deco" />
          <div className="home-hero-main">
            <div className="eyebrow" style={{ position: 'relative', color: 'var(--teal-soft)' }}>
              Primpy {city.name}
            </div>
            <h1 className="h-hero" style={{ position: 'relative', maxWidth: 760 }}>
              {copy.h1}
            </h1>
            <p style={{ position: 'relative', margin: 0, fontSize: 19, maxWidth: 560, lineHeight: 1.45, color: 'var(--teal-soft)' }}>{copy.intro}</p>
            <div className="row" style={{ position: 'relative', gap: 10, alignItems: 'center' }}>
              <CityPicker variant="hero" value={city.slug} counts={loading ? undefined : counts} onChange={(s) => navigate(`/city/${s}`)} />
              {venues.length > 0 && (
                <button className="btn btn-ink h48" style={{ padding: '0 22px' }} onClick={() => navigate(`/search?city=${city.slug}`)}>
                  Search {city.name}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {error ? (
        <section className="wrap" style={{ paddingTop: 40 }}>
          <ErrorCard title="We couldn't load venues" text="Check your connection and try again." onRetry={retry} />
        </section>
      ) : !loading && venues.length === 0 ? (
        <section className="wrap" style={{ paddingTop: 40, paddingBottom: 40 }}>
          <CityComingSoon city={city} />
        </section>
      ) : (
        <>
          <section className="wrap" style={{ paddingTop: 40 }}>
            <h2 className="h-section" style={{ marginBottom: 18 }}>Browse {city.name} by treatment</h2>
            <div className="hscroll home-row home-cats">
              {categories.map((c) => (
                <button key={c.id} className="home-cat" onClick={() => navigate(`/c/${c.id}?city=${city.slug}`)}>
                  <img src={c.image} alt="" />
                  <span>{c.name}</span>
                  {!loading && <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>{catCount(c.id) || 'Soon'}</span>}
                </button>
              ))}
            </div>
          </section>
          <section className="wrap" style={{ paddingTop: 40, paddingBottom: 40 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 18 }}>
              <h2 className="h-section">Top rated in {city.name}</h2>
              <button className="btn-text" onClick={() => navigate(`/search?sort=rating&city=${city.slug}`)}>
                See all
              </button>
            </div>
            {venues.some((v) => v.example) && <ExamplesNote />}
            <div className="grid-cards eq-cards" style={{ marginTop: 12 }}>
              {loading ? [0, 1, 2].map((i) => <CardSkeleton key={i} />) : venues.slice(0, 9).map((v) => <SlotCard key={v.id} venue={v} />)}
            </div>
          </section>
        </>
      )}

      {venues.length > 0 && (
      <section className="wrap" style={{ paddingBottom: 32 }}>
        <h2 className="h-card" style={{ fontSize: 20, marginBottom: 10 }}>Popular areas</h2>
        <div className="row" style={{ gap: 8 }}>
          {city.areas.map((a) => (
            <button key={a} className="chip" onClick={() => navigate(`/search?city=${city.slug}&area=${encodeURIComponent(a)}`)}>
              {a}
            </button>
          ))}
        </div>
      </section>
      )}

      <section className="wrap" style={{ paddingBottom: 80 }}>
        <Link to="/for-business" className="biz-teaser">
          <span>
            <strong>Own a salon in {city.name}?</strong> Get listed on Primpy — free to list, no new-client premium.
          </span>
          <span className="biz-teaser-cta" aria-hidden="true">For business →</span>
        </Link>
      </section>
    </>
  );
}
