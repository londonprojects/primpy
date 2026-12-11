/**
 * Cities Primpy covers (or is about to). London first: it is the default everywhere and the only
 * city where the built-in example venues appear.
 *
 * A venue's city is derived from its `users` doc (see `cityForVenueDoc`): an explicit `city`
 * field if it names one of these cities, else the address city/region fields, else the postcode
 * area, else London.
 */
export interface City {
  slug: string;
  name: string;
  /** Map centre. */
  lat: number;
  lng: number;
  /** Neighbourhoods offered as area suggestions and matched against venue addresses. */
  areas: string[];
  /** UK postcode areas (the letters at the start of the outward code) that belong to this city. */
  postcodeAreas: string[];
}

export const cities: City[] = [
  {
    slug: 'london',
    name: 'London',
    lat: 51.5072,
    lng: -0.1276,
    areas: [
      'Shoreditch', 'Islington', 'Hackney', 'Camden', 'Soho', 'Clapham', 'Brixton', 'Peckham',
      'Notting Hill', 'Chelsea', 'Kensington', 'Marylebone', 'Fulham', 'Battersea', 'Canary Wharf',
      'Greenwich', 'Stratford', 'Wimbledon', 'Richmond', 'Dalston',
    ],
    postcodeAreas: ['E', 'EC', 'N', 'NW', 'SE', 'SW', 'W', 'WC', 'BR', 'CR', 'DA', 'EN', 'HA', 'IG', 'KT', 'RM', 'SM', 'TW', 'UB'],
  },
  {
    slug: 'manchester',
    name: 'Manchester',
    lat: 53.4808,
    lng: -2.2426,
    areas: ['Northern Quarter', 'Ancoats', 'Spinningfields', 'Deansgate', 'Didsbury', 'Chorlton', 'Salford Quays', 'Altrincham'],
    postcodeAreas: ['M'],
  },
  {
    slug: 'birmingham',
    name: 'Birmingham',
    lat: 52.4862,
    lng: -1.8904,
    areas: ['Jewellery Quarter', 'Digbeth', 'Edgbaston', 'Harborne', 'Moseley', 'Kings Heath', 'Sutton Coldfield'],
    postcodeAreas: ['B'],
  },
  {
    slug: 'bristol',
    name: 'Bristol',
    lat: 51.4545,
    lng: -2.5879,
    areas: ['Clifton', 'Stokes Croft', 'Gloucester Road', 'Redland', 'Bedminster', 'Southville', 'Harbourside'],
    postcodeAreas: ['BS'],
  },
  {
    slug: 'edinburgh',
    name: 'Edinburgh',
    lat: 55.9533,
    lng: -3.1883,
    areas: ['New Town', 'Old Town', 'Leith', 'Stockbridge', 'Bruntsfield', 'Morningside', 'Marchmont'],
    postcodeAreas: ['EH'],
  },
  {
    slug: 'leeds',
    name: 'Leeds',
    lat: 53.8008,
    lng: -1.5491,
    areas: ['City Centre', 'Headingley', 'Chapel Allerton', 'Roundhay', 'Horsforth', 'Kirkstall'],
    postcodeAreas: ['LS'],
  },
  {
    slug: 'glasgow',
    name: 'Glasgow',
    lat: 55.8642,
    lng: -4.2518,
    areas: ['West End', 'Merchant City', 'Finnieston', 'Southside', 'Shawlands', 'Dennistoun'],
    postcodeAreas: ['G'],
  },
  {
    slug: 'liverpool',
    name: 'Liverpool',
    lat: 53.4084,
    lng: -2.9916,
    areas: ['Baltic Triangle', 'Ropewalks', 'Georgian Quarter', 'Lark Lane', 'Allerton', 'Woolton'],
    postcodeAreas: ['L'],
  },
];

export const DEFAULT_CITY_SLUG = 'london';
export const DEFAULT_CITY: City = cities[0];

/** City for a slug ("london", "Manchester" also accepted), or undefined. */
export function cityBySlug(slug: string | null | undefined): City | undefined {
  if (!slug) return undefined;
  const s = slug.trim().toLowerCase();
  return cities.find((c) => c.slug === s || c.name.toLowerCase() === s);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

/** City whose name, or one of whose areas, is exactly this text ("Islington" → London). */
export function cityForPlaceName(text: unknown): City | undefined {
  if (typeof text !== 'string' || !text.trim()) return undefined;
  const n = norm(text);
  return (
    cities.find((c) => norm(c.name) === n || c.slug === n) ??
    // "Greater London", "City of Edinburgh", "Manchester City Centre"
    cities.find((c) => n.split(' ').includes(c.slug) && n.length <= c.slug.length + 16) ??
    cities.find((c) => c.areas.some((a) => norm(a) === n))
  );
}

/** UK postcode (full or outward code) anywhere in the text → its letters area ("SW1A 1AA" → "SW"). */
export function postcodeArea(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  const m = text.toUpperCase().match(/\b([A-Z]{1,2})[0-9][0-9A-Z]?(?:\s*[0-9][A-Z]{2})?\b/);
  return m ? m[1] : null;
}

/** City for a postcode (or the first postcode-like token in an address that maps to a city we cover). */
export function cityForPostcode(text: unknown, { fullOnly = false } = {}): City | undefined {
  if (typeof text !== 'string') return undefined;
  const re = fullOnly
    ? /\b([A-Z]{1,2})[0-9][0-9A-Z]?\s*[0-9][A-Z]{2}\b/g // free text: only whole postcodes ("Unit B1" is not Birmingham)
    : /\b([A-Z]{1,2})[0-9][0-9A-Z]?(?:\s*[0-9][A-Z]{2})?\b/g;
  for (const m of text.toUpperCase().matchAll(re)) {
    const city = cities.find((c) => c.postcodeAreas.includes(m[1]));
    if (city) return city;
  }
  return undefined;
}

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * City of a venue (`users` doc): explicit `city`, then the address city / region fields, then the
 * postcode (its own field or one found in the address), else London.
 */
export function cityForVenueDoc(d: Record<string, unknown>): City {
  return (
    cityBySlug(s(d.city)) ??
    cityForPlaceName(d.city) ??
    cityForPlaceName(d.barberAddressCity) ??
    cityForPlaceName(d.barberAddressRegion) ??
    cityForPostcode(s(d.postcode)) ??
    cityForPostcode(s(d.barberAddressPostcode)) ??
    cityForPostcode([s(d.barberAddressLine1), s(d.barberAddressLine2), s(d.address)].join(' '), { fullOnly: true }) ??
    DEFAULT_CITY
  );
}
