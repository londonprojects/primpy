import test from 'node:test'
import assert from 'node:assert/strict'
import {
  exactPrice,
  extractVenueFromHtml,
  hoursFromSpecification,
  hoursFromText,
  isoDurationMinutes,
  postcodesIn,
} from '../websitePrefill.js'

const page = (jsonld, body = '') =>
  `<!doctype html><html><head><title>Salon</title><script type="application/ld+json">${JSON.stringify(jsonld)}</script></head><body>${body}</body></html>`

const FULL = {
  '@context': 'https://schema.org',
  '@type': 'BeautySalon',
  name: 'Glow &amp; Co',
  telephone: '020 7946 0000',
  address: {
    '@type': 'PostalAddress',
    streetAddress: '12 Upper Street',
    addressLocality: 'London',
    postalCode: 'n1 0pq',
  },
  openingHoursSpecification: [
    { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Monday', 'Tuesday', 'https://schema.org/Wednesday'], opens: '09:00', closes: '18:00' },
    { '@type': 'OpeningHoursSpecification', dayOfWeek: 'Saturday', opens: '10:00:00', closes: '16:00:00' },
    { '@type': 'OpeningHoursSpecification', dayOfWeek: 'Sunday', opens: '00:00', closes: '00:00' },
    // Christmas hours: dated, so not the regular week.
    { '@type': 'OpeningHoursSpecification', dayOfWeek: 'Thursday', opens: '10:00', closes: '12:00', validFrom: '2026-12-24', validThrough: '2026-12-24' },
  ],
  hasOfferCatalog: {
    '@type': 'OfferCatalog',
    name: 'Treatments',
    itemListElement: [
      { '@type': 'OfferCatalog', name: 'Nails', itemListElement: [
        { '@type': 'Offer', price: '32.00', priceCurrency: 'GBP', itemOffered: { '@type': 'Service', name: 'Gel manicure', timeRequired: 'PT45M' } },
        { '@type': 'Offer', priceSpecification: { '@type': 'PriceSpecification', minPrice: 40, maxPrice: 55, priceCurrency: 'GBP' }, itemOffered: { '@type': 'Service', name: 'BIAB' } },
      ] },
      { '@type': 'Offer', price: 'from £30', itemOffered: { '@type': 'Service', name: 'Brow lamination' } },
      { '@type': 'Offer', price: 25, priceCurrency: 'EUR', itemOffered: { '@type': 'Service', name: 'Lash lift' } },
      { '@type': 'Offer', price: '£55', itemOffered: { '@type': 'Service', name: 'Facial', timeRequired: 'PT1H' } },
    ],
  },
}

test('JSON-LD: name, address, phone, hours and treatments exactly as stated', () => {
  const r = extractVenueFromHtml(page(FULL))
  assert.equal(r.name, 'Glow & Co')
  assert.equal(r.addressLine1, '12 Upper Street')
  assert.equal(r.city, 'London')
  assert.equal(r.postcode, 'N1 0PQ')
  assert.equal(r.phone, '020 7946 0000')
  assert.deepEqual(r.openingHours, {
    monday: '09:00-18:00',
    tuesday: '09:00-18:00',
    wednesday: '09:00-18:00',
    saturday: '10:00-16:00',
    sunday: 'closed',
  })
  // Thursday/Friday aren't stated (the dated rule is ignored): left blank, never filled in.
  assert.equal(r.openingHours.thursday, undefined)
  assert.equal(r.openingHours.friday, undefined)
  assert.deepEqual(r.treatments, [
    { name: 'Gel manicure', price: 32, duration: 45 },
    { name: 'BIAB', price: null, duration: null }, // a range is not a price
    { name: 'Brow lamination', price: null, duration: null }, // "from £30" is not a price
    { name: 'Lash lift', price: null, duration: null }, // not GBP
    { name: 'Facial', price: 55, duration: 60 },
  ])
  assert.deepEqual(r.sources.name, 'json-ld')
  assert.ok(r.found.includes('treatments'))
})

test('nothing on the page -> nothing extracted (no defaults)', () => {
  const r = extractVenueFromHtml('<html><head><title>Best salon in London</title><meta property="og:site_name" content="Best Salon"></head><body><p>Gel nails £30. Open Mon-Fri 9-5.</p></body></html>')
  assert.deepEqual(r.found, [])
  assert.equal(r.name, undefined)
  assert.equal(r.treatments, undefined)
  assert.equal(r.openingHours, undefined)
  assert.equal(r.postcode, undefined)
})

test('malformed JSON-LD and non-business nodes are ignored', () => {
  const html = `<script type="application/ld+json">{ not json</script>${page({ '@type': 'WebSite', name: 'My Site' })}`
  assert.deepEqual(extractVenueFromHtml(html).found, [])
})

test('@graph, array @type and openingHours text', () => {
  const html = page({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', name: 'site' },
      { '@type': ['HairSalon', 'LocalBusiness'], name: 'Cutters', openingHours: ['Mo-Fr 09:00-17:30', 'Sa 09:00-13:00'], address: '1 High St, Leeds LS1 4AB' },
    ],
  })
  const r = extractVenueFromHtml(html)
  assert.equal(r.name, 'Cutters')
  assert.equal(r.addressLine1, '1 High St, Leeds LS1 4AB')
  assert.equal(r.postcode, 'LS1 4AB')
  assert.equal(r.openingHours.friday, '09:00-17:30')
  assert.equal(r.openingHours.saturday, '09:00-13:00')
  assert.equal(r.openingHours.sunday, undefined)
})

test('split shifts / conflicting hours for a day are left blank', () => {
  const h = hoursFromSpecification([
    { dayOfWeek: 'Monday', opens: '09:00', closes: '12:00' },
    { dayOfWeek: 'Monday', opens: '13:00', closes: '17:00' },
    { dayOfWeek: 'Tuesday', opens: '09:00', closes: '17:00' },
    { dayOfWeek: 'Wednesday', opens: '22:00', closes: '02:00' }, // overnight
  ])
  assert.deepEqual(h, { tuesday: '09:00-17:00' })
  assert.deepEqual(hoursFromText('Mo-Fr 9:00-17:00; Mo 10:00-12:00'), {
    tuesday: '09:00-17:00', wednesday: '09:00-17:00', thursday: '09:00-17:00', friday: '09:00-17:00',
  })
})

test('microdata fallback inside a business itemscope, and postcode from a single <address>', () => {
  const html = `<div itemscope itemtype="https://schema.org/NailSalon">
    <h1 itemprop="name">Polished</h1>
    <span itemprop="streetAddress">4 Mill Lane</span>, <span itemprop="addressLocality">Bristol</span>
    <meta itemprop="openingHours" content="Tu-Sa 10:00-18:00">
  </div><address>4 Mill Lane, Bristol BS1 5TR</address>`
  const r = extractVenueFromHtml(html)
  assert.equal(r.name, 'Polished')
  assert.equal(r.addressLine1, '4 Mill Lane')
  assert.equal(r.city, 'Bristol')
  assert.equal(r.postcode, 'BS1 5TR')
  assert.equal(r.sources.postcode, 'address-tag')
  assert.equal(r.openingHours.tuesday, '10:00-18:00')
  assert.equal(r.openingHours.monday, undefined)
})

test('microdata without a business itemtype is not trusted; two postcodes -> none', () => {
  const html = `<span itemprop="name">Something</span><address>Shop: E1 6AN. Head office: SW1A 1AA</address>`
  const r = extractVenueFromHtml(html)
  assert.equal(r.name, undefined)
  assert.equal(r.postcode, undefined)
})

test('helpers', () => {
  assert.equal(exactPrice('45'), 45)
  assert.equal(exactPrice('£45.50'), 45.5)
  assert.equal(exactPrice(45, 'GBP'), 45)
  assert.equal(exactPrice('45-60'), null)
  assert.equal(exactPrice('£45+'), null)
  assert.equal(exactPrice('0'), null)
  assert.equal(exactPrice(30, 'USD'), null)
  assert.equal(isoDurationMinutes('PT1H30M'), 90)
  assert.equal(isoDurationMinutes('P1D'), null)
  assert.deepEqual(postcodesIn('ec1v 9hl and EC1V9HL'), ['EC1V 9HL'])
})
