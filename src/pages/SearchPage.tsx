import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { categories, categoryById } from '../config/categories';
import { useVenues } from '../hooks/useVenues';
import { useNarrow } from '../hooks/useMedia';
import { fromPrice, realVenueCounts, venuesInCity } from '../services/venues';
import { useCity } from '../hooks/useCity';
import CityPicker from '../components/CityPicker';
import CityComingSoon from '../components/CityComingSoon';
import { ResultRow } from '../components/VenueCards';
import MapPanel from '../components/MapPanel';
import { ErrorCard, ExamplesNote, ResultSkeleton, Segmented } from '../components/ui';

type Sort = 'rating' | 'price';
const WHEN_LABEL: Record<string, string> = { today: 'today', tomorrow: 'tomorrow', weekend: 'this weekend' };
/** Below this many mappable results the desktop map is mostly empty space, so results take the full width. */
const MIN_MAP_PINS = 3;

/** Keywords too generic to mean one category on their own. */
const GENERIC = new Set(['treatment', 'body', 'cut', 'style', 'styling', 'color', 'colour', 'gel', 'glam', 'laser', 'cleanse', 'highlight']);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
const CATEGORY_TERMS: [string, string][] = categories.flatMap((c) =>
  [c.id, c.name, ...c.name.split(/&|,/), ...c.keywords.filter((k) => !GENERIC.has(k))].map((t) => [norm(t), c.id] as [string, string]),
);
const plural = (a: string, b: string) => a === b || a === `${b}s` || a === `${b}es` || b === `${a}s` || b === `${a}es`;
/** Category id when the whole query is just a category name, slug or synonym ("nails", "Nail", "brows", "manicure"). */
function queryCategory(q: string): string | null {
  const n = norm(q);
  if (n.length < 3) return null;
  return CATEGORY_TERMS.find(([t]) => plural(n, t))?.[1] ?? null;
}

export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const narrow = useNarrow();
  const { venues: allVenues, loading, error, retry } = useVenues();
  // City (SUPPLY): ?city= wins, else the remembered choice, else London.
  const { city, setCity } = useCity();
  const venues = useMemo(() => venuesInCity(allVenues, city.slug), [allVenues, city.slug]);
  const counts = useMemo(() => realVenueCounts(allVenues), [allVenues]);

  const category = params.get('category') ?? '';
  const sort: Sort = params.get('sort') === 'price' ? 'price' : 'rating';
  const when = params.get('when') ?? '';
  const urlQ = params.get('q') ?? '';
  const urlArea = params.get('area') ?? '';
  const [q, setQ] = useState(urlQ);
  const [area, setArea] = useState(urlArea);
  const [view, setView] = useState<'list' | 'map'>('list');
  const [mapSel, setMapSel] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [barHidden, setBarHidden] = useState(false);
  const [headerH, setHeaderH] = useState(71);
  const timer = useRef<number>(undefined);
  /** The q value this page last wrote to the URL while typing (not converted to a category mid-typing). */
  const typed = useRef<string | null>(null);

  // Build on the live URL, not the `params` from this render: several updates can land before the
  // router re-renders (e.g. a q→category conversion followed by the typing debounce).
  const setParam = (patch: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };

  // Typing updates the URL after a pause.
  useEffect(() => {
    const t = window.setTimeout(() => {
      const live = new URLSearchParams(window.location.search);
      if (q !== (live.get('q') ?? '') || area !== (live.get('area') ?? '')) {
        typed.current = q;
        setParam({ q, area });
      }
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, area]);

  // A q that arrives from outside (initial load, header/home search) and is just a category name
  // becomes that category, so "nails" highlights the Nails chip. Also keeps the inputs in sync.
  useEffect(() => {
    if (urlQ && urlQ !== typed.current) {
      const cat = queryCategory(urlQ);
      if (cat) {
        setQ('');
        typed.current = '';
        setParam({ q: '', category: cat });
        return;
      }
    }
    if (urlQ !== typed.current && urlQ !== q) setQ(urlQ);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlQ]);
  useEffect(() => {
    if (urlArea !== area) setArea(urlArea);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlArea]);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const cat = queryCategory(q);
    typed.current = cat ? '' : q;
    if (cat) setQ('');
    setParam(cat ? { q: '', area, category: cat } : { q, area });
    setExpanded(false);
    (document.activeElement as HTMLElement | null)?.blur?.();
  };

  // Brief skeleton whenever the filters change.
  const filterKey = `${urlQ}|${urlArea}|${category}|${sort}|${city.slug}`;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSettling(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSettling(false), 700);
    return () => window.clearTimeout(timer.current);
  }, [filterKey]);

  // Mobile: the sticky search bar sits under the header, hides on scroll down and returns on scroll up.
  useLayoutEffect(() => {
    if (!narrow) return;
    const h = document.querySelector('.header')?.getBoundingClientRect().height;
    if (h) setHeaderH(Math.round(h));
  }, [narrow]);
  useEffect(() => {
    if (!narrow) {
      setBarHidden(false);
      return;
    }
    let last = window.scrollY;
    const on = () => {
      const y = window.scrollY;
      if (y < 80 || y < last - 6) setBarHidden(false);
      else if (y > last + 6) setBarHidden(true);
      if (Math.abs(y - last) > 6) last = y;
    };
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, [narrow]);
  useEffect(() => {
    if (expanded) setBarHidden(false);
  }, [expanded]);

  const results = useMemo(() => {
    const ql = urlQ.toLowerCase().trim();
    const al = urlArea.toLowerCase().trim();
    const out = venues.filter((v) => {
      if (category && !v.categories.includes(category)) return false;
      if (al && !`${v.address} ${v.city} ${v.area}`.toLowerCase().includes(al)) return false;
      if (ql) {
        const hay = [v.name, v.bio, ...v.treatments.map((t) => t.name), ...v.categories.map((c) => categoryById(c)?.name)]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(ql)) return false;
      }
      return true;
    });
    return sort === 'price'
      ? out.sort((a, b) => (fromPrice(a) || Infinity) - (fromPrice(b) || Infinity))
      : out.sort((a, b) => b.rating - a.rating);
  }, [venues, urlQ, urlArea, category, sort]);

  const busy = loading || settling;
  const catName = category ? (categoryById(category)?.name ?? category) : '';
  const count =
    `${results.length} venue${results.length === 1 ? '' : 's'}` +
    (category ? ` for ${catName}` : '') +
    (urlArea ? ` in ${urlArea}` : ` in ${city.name}`) +
    (WHEN_LABEL[when] ? ` · ${WHEN_LABEL[when]}` : '');

  const mappable = results.filter((v) => v.coordinate).length;
  const hasExamples = results.some((v) => v.example);
  useEffect(() => {
    if (view === 'map' && mappable === 0) setView('list');
  }, [view, mappable]);

  const showList = !narrow || view === 'list';
  const showMap = narrow ? view === 'map' : mappable >= MIN_MAP_PINS;
  const viewToggle = mappable > 0 && <Segmented small options={[['list', 'List'], ['map', 'Map']]} value={view} onChange={setView} />;
  const sortLabel = sort === 'price' ? 'Cheapest' : 'Top rated';

  const clearAll = () => {
    setQ('');
    setArea('');
    typed.current = '';
    setParams(new URLSearchParams({ city: city.slug }), { replace: true });
  };

  const controls = (
    <form className="row" style={{ gap: 8 }} onSubmit={submit} role="search">
      <input className="input h48" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Treatment or venue" enterKeyHint="search" autoFocus={narrow} aria-label="Treatment or venue" style={{ flex: '2 1 220px', width: 'auto', padding: '0 16px' }} />
      <CityPicker value={city.slug} onChange={(slug) => { setCity(slug); setParam({ city: slug }); }} counts={loading ? undefined : counts} />
      <input className="input h48" value={area} onChange={(e) => setArea(e.target.value)} placeholder="Area" list="search-areas" enterKeyHint="search" aria-label="Area" style={{ flex: '1 1 140px', width: 'auto', padding: '0 16px' }} />
      <datalist id="search-areas">
        {city.areas.map((a) => <option key={a} value={a} />)}
      </datalist>
      <Segmented options={[['rating', 'Top rated'], ['price', 'Cheapest']]} value={sort} onChange={(s) => setParam({ sort: s === 'price' ? 'price' : '' })} />
      {narrow && (
        <button type="submit" className="btn btn-ink h48" style={{ marginLeft: 'auto' }}>
          Done
        </button>
      )}
      <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
    </form>
  );

  const chips = (
    <div className="hscroll search-chips" role="group" aria-label="Category">
      {[{ id: '', name: 'All' }, ...categories].map((c) => (
        <button key={c.id} className={`chip${category === c.id ? ' on' : ''}`} aria-pressed={category === c.id} onClick={() => setParam({ category: c.id })}>
          {c.name}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <div className={`sticky-sub search-bar${barHidden ? ' hidden' : ''}`} style={narrow ? { top: headerH } : undefined}>
        <div className="wrap" style={{ paddingTop: narrow ? 10 : 14, paddingBottom: narrow ? 10 : 14, display: 'flex', flexDirection: 'column', gap: narrow ? 10 : 12 }}>
          {narrow && !expanded ? (
            <button className="search-summary" onClick={() => setExpanded(true)} aria-expanded={false} aria-label="Edit search">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" style={{ flex: '0 0 auto', color: 'var(--muted)' }}>
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <span className="sum-text">
                {urlQ || catName || 'Any treatment'}
                <span> · {urlArea ? `${urlArea}, ${city.name}` : city.name} · {sortLabel}</span>
              </span>
              <span className="sum-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
                  <circle cx="16" cy="7" r="2" />
                  <circle cx="10" cy="17" r="2" />
                </svg>
              </span>
            </button>
          ) : (
            controls
          )}
          {chips}
        </div>
      </div>
      <div className="wrap" style={{ paddingTop: narrow ? 16 : 20, paddingBottom: 64, display: 'flex', gap: 24, alignItems: 'flex-start' }}>
        {showList && (
          <div className="search-results" style={{ flex: '1 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: narrow ? 10 : 14 }}>
            <div className="between">
              <div className="display" style={{ fontWeight: 700, fontSize: narrow ? 20 : 24, letterSpacing: '-.01em' }}>
                {busy ? 'Searching…' : count}
              </div>
              {narrow && viewToggle}
            </div>
            {!busy && !error && hasExamples && <ExamplesNote />}
            {error ? (
              <ErrorCard title="We couldn't load venues" text="Check your connection and try again. Your filters are saved." onRetry={retry} />
            ) : busy ? (
              [0, 1, 2].map((i) => <ResultSkeleton key={i} />)
            ) : venues.length === 0 ? (
              <CityComingSoon city={city} compact />
            ) : results.length === 0 ? (
              <div className="empty">
                <div className="empty-title">{urlQ ? `No venues match “${urlQ}”` : 'No venues match these filters'}</div>
                <p>
                  {[urlQ && 'Try a different treatment', urlArea && 'widen the area', category && 'pick another category'].filter(Boolean).join(', ') ||
                    'Try another treatment or area'}
                  .
                </p>
                <button className="btn btn-ink btn-sm h44" style={{ fontSize: 15 }} onClick={clearAll}>
                  Clear filters
                </button>
                <p style={{ margin: '22px 0 0', fontSize: 14 }}>Or browse a category</p>
                <div className="search-empty-cats" style={{ marginTop: 10 }}>
                  {categories
                    .filter((c) => c.id !== category)
                    .slice(0, 6)
                    .map((c) => (
                      <button
                        key={c.id}
                        className="chip"
                        onClick={() => {
                          setQ('');
                          typed.current = '';
                          setParam({ q: '', category: c.id });
                        }}
                      >
                        {c.emoji} {c.name}
                      </button>
                    ))}
                </div>
              </div>
            ) : (
              results.map((v) => <ResultRow key={v.id} venue={v} />)
            )}
          </div>
        )}
        {showMap && (
          <MapPanel
            venues={busy ? [] : results}
            selected={mapSel}
            onSelect={setMapSel}
            toolbar={narrow ? <Segmented small onWhite options={[['list', 'List'], ['map', 'Map']]} value={view} onChange={setView} style={{ position: 'absolute', right: 12, top: 12, zIndex: 4, boxShadow: '0 4px 12px rgba(0,0,0,.08)' }} /> : undefined}
            style={{ flex: '1 1 380px', position: 'sticky', top: narrow ? headerH + 120 : 200, height: narrow ? '60vh' : 'calc(100vh - 230px)', minHeight: 360 }}
          />
        )}
      </div>
    </>
  );
}
