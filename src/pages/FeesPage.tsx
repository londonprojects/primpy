import { useNavigate } from 'react-router-dom';
import { BackLink } from '../components/ui';

// TODO(content): placeholder fees wording — confirm with the business before launch.
const SECTIONS: [string, string[]][] = [
  [
    'No Primpy fee',
    [
      'Primpy does not charge you a booking fee, service fee or commission. The price you see for a treatment is the venue’s price, and that is what you pay — nothing is added on top for using Primpy.',
    ],
  ],
  [
    'Treatment prices',
    [
      'Each venue sets its own prices for the treatments it offers. Prices are shown before you confirm a booking. A venue may change its prices at any time, but the price shown when you book is the price that applies to that booking.',
    ],
  ],
  [
    'Deposits',
    [
      'Some venues ask for a deposit when you book, set as a percentage of the treatment price. Many venues ask for none. Where a deposit applies, the amount is shown clearly before you pay, and it counts towards the total — the rest is paid at the venue.',
    ],
  ],
  [
    'How you pay',
    [
      'Depending on the venue, you either pay the whole amount at booking, pay a deposit now and the rest at the venue, or pay nothing until you’re at the venue on the day.',
      'Card payments are handled securely by our payment provider. Primpy does not store your card details.',
    ],
  ],
  [
    'Cancellations and refunds',
    [
      'Cancelling or rescheduling is free up to 24 hours before your appointment. Inside 24 hours, a venue may keep your deposit. Any refund of a deposit or prepayment follows the cancellation terms and the venue’s own policy.',
    ],
  ],
];

export default function FeesPage() {
  const navigate = useNavigate();
  return (
    <div className="wrap w780 page">
      <BackLink onClick={() => navigate('/help')}>Help &amp; policies</BackLink>
      <h1 className="h-page" style={{ margin: '14px 0 6px' }}>Fees</h1>
      <p className="muted" style={{ fontSize: 14, margin: '0 0 24px' }}>What you pay when you book with Primpy.</p>

      <div className="card card-pad">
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
