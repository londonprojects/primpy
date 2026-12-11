import { cities } from '../config/cities';

/**
 * City switcher: a styled native <select> (best on phones). `counts` = real venues per city slug;
 * cities with none are labelled "coming soon".
 */
export default function CityPicker({
  value,
  onChange,
  counts,
  variant = 'light',
  id,
}: {
  value: string;
  onChange: (slug: string) => void;
  counts?: Record<string, number>;
  variant?: 'light' | 'hero';
  id?: string;
}) {
  return (
    <label className={`city-pick city-pick-${variant}`}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z" />
        <circle cx="12" cy="9.5" r="2.5" />
      </svg>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-label="City">
        {cities.map((c) => (
          <option key={c.slug} value={c.slug}>
            {c.name}
            {counts && c.slug !== 'london' && !counts[c.slug] ? ' (coming soon)' : ''}
          </option>
        ))}
      </select>
      <svg className="city-pick-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </label>
  );
}
