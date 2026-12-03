import { useNavigate } from 'react-router-dom';
import { BackLink } from '../components/ui';

// TODO(content): placeholder terms wording — confirm with legal before launch.
const UPDATED = '3 December 2026';

const SECTIONS: [string, string[]][] = [
  [
    'Using Primpy',
    [
      'Primpy lets you discover venues and book beauty, hair and wellness treatments. You must be at least 18 years old, or have a parent or guardian book on your behalf, to use the service.',
      'Keep your account details accurate and your password private. You are responsible for activity that happens under your account.',
    ],
  ],
  [
    'Bookings',
    [
      'When you book, you enter an agreement directly with the venue to provide the treatment. Primpy helps arrange and manage that booking but is not the provider of the treatment itself.',
      'Prices, availability and treatment details are set by the venue and may change before you book.',
    ],
  ],
  [
    'Changes, cancellations and no-shows',
    [
      'You can cancel or reschedule for free up to 24 hours before your appointment. Inside 24 hours, the venue may keep any deposit you have paid.',
      'Repeated late cancellations or missed appointments may limit your ability to book in future.',
    ],
  ],
  [
    'Prices and fees',
    [
      'Treatment prices are set by each venue, not by Primpy, and are shown before you confirm a booking. A venue may change its prices at any time, but the price shown when you book is the price that applies to that booking.',
      'Some venues ask for a deposit, set as a percentage of the treatment price. Where a deposit applies, the amount is shown before you pay. Primpy does not add a separate booking or service fee on top of the venue’s price.',
    ],
  ],
  [
    'Payments',
    [
      'You pay a deposit or the full amount at booking only where the venue requires it. Otherwise you pay the venue on the day.',
      'Refunds of deposits or prepayments are handled according to the cancellation terms above and the venue’s own policy.',
    ],
  ],
  [
    'Gift cards',
    [
      'Gift card balances never expire and can be split across multiple bookings. Gift cards cannot be exchanged for cash.',
    ],
  ],
  [
    'Your account and Snip',
    [
      'Primpy and Snip share one account and one booking system, so bookings you make here also appear in Snip.',
      'You can download or delete your data at any time from the Privacy & data screen.',
    ],
  ],
  [
    'Liability',
    [
      'The treatment itself is provided by the venue, and any concerns about a treatment should be raised with them. Nothing in these terms limits rights you have under law that cannot be excluded.',
    ],
  ],
  [
    'Changes to these terms',
    [
      'We may update these terms from time to time. We’ll show the date of the latest version at the top of this screen, and significant changes will be highlighted in the app.',
    ],
  ],
];

export default function TermsPage() {
  const navigate = useNavigate();
  return (
    <div className="wrap w780 page">
      <BackLink onClick={() => navigate('/account/privacy')}>Privacy &amp; data</BackLink>
      <h1 className="h-page" style={{ margin: '14px 0 6px' }}>Terms of use</h1>
      <p className="muted" style={{ fontSize: 14, margin: '0 0 24px' }}>Last updated {UPDATED}</p>

      <div className="card card-pad" style={{ marginBottom: 16 }}>
        {SECTIONS.map(([heading, paras], i) => (
          <section key={heading} style={{ paddingTop: i === 0 ? 0 : 20, marginTop: i === 0 ? 0 : 20, borderTop: i === 0 ? 'none' : '1px solid var(--line)' }}>
            <h2 style={{ fontSize: 18, fontWeight: 700, margin: '0 0 8px' }}>{heading}</h2>
            {paras.map((p) => (
              <p key={p} className="muted" style={{ fontSize: 15, lineHeight: 1.55, margin: '0 0 10px' }}>{p}</p>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
