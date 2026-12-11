import { useNavigate } from 'react-router-dom';

type Kind = 'venue' | 'booking' | 'page';

const COPY: Record<Kind, { title: string; text: string; primary: { label: string; to: string } }> = {
  venue: {
    title: 'This venue has gone for a makeover…',
    text: 'and hasn’t come back. It may have moved, or stopped taking bookings on Primpy. Plenty of other chairs are warm and waiting, though.',
    primary: { label: 'Find somewhere similar', to: '/search' },
  },
  booking: {
    title: 'That booking has slipped through the comb',
    text: 'It might belong to another account, or it was cancelled. Don’t worry: your other bookings are safe and sound.',
    primary: { label: 'See my bookings', to: '/appointments' },
  },
  page: {
    title: 'Bad hair day? This page doesn’t exist',
    text: 'The link may be old or have a typo in it. Let’s get you back to looking fabulous.',
    primary: { label: 'Explore treatments', to: '/search' },
  },
};

export default function NotFoundPage({ kind = 'page' }: { kind?: Kind }) {
  const navigate = useNavigate();
  const c = COPY[kind];
  return (
    <div className="wrap w560 nf" style={{ padding: 'clamp(48px,10vw,120px) var(--gutter) 64px', textAlign: 'center' }}>
      <div className="nf-code display" aria-label="404">
        <span aria-hidden="true">4</span>
        <span className="nf-zero" aria-hidden="true" />
        <span aria-hidden="true">4</span>
      </div>
      <h1 className="display" style={{ fontWeight: 800, fontSize: 'clamp(28px,4vw,40px)', letterSpacing: '-.03em', margin: '20px 0 10px', textWrap: 'balance' }}>
        {c.title}
      </h1>
      <p className="muted" style={{ fontSize: 16, lineHeight: 1.5, margin: '0 auto 24px', maxWidth: 440, textWrap: 'pretty' }}>
        {c.text}
      </p>
      <div className="row" style={{ gap: 10, justifyContent: 'center' }}>
        <button className="btn btn-teal h52 btn-bold" onClick={() => navigate(c.primary.to)}>
          {c.primary.label}
        </button>
        <button className="btn btn-outline h52" onClick={() => navigate('/')}>
          Take me home
        </button>
      </div>
    </div>
  );
}
