import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import NotFoundArt from '../components/NotFoundArt';
import { NOT_FOUND, PAGE_SEO } from '../config/siteContent';

type Kind = 'venue' | 'booking' | 'page';

const COPY: Record<Kind, { sign: [string, string]; title: string; text: string; primary: { label: string; to: string } }> = {
  venue: {
    sign: ['GONE FOR', 'A TRIM'],
    title: 'This venue has gone for a makeover…',
    text: 'and hasn’t come back. It may have moved, or stopped taking bookings on Primpy. Plenty of other chairs are warm and waiting, though.',
    primary: { label: 'Find somewhere similar', to: '/search' },
  },
  booking: {
    sign: ['LOST &', 'FOUND?'],
    title: 'That booking has slipped through the comb',
    text: 'It might belong to another account, or it was cancelled. Don’t worry: your other bookings are safe and sound.',
    primary: { label: 'See my bookings', to: '/appointments' },
  },
  page: {
    sign: ['WRONG', 'TURN!'],
    title: NOT_FOUND.h1,
    text: NOT_FOUND.intro,
    primary: { label: 'Explore treatments', to: '/search' },
  },
};

export default function NotFoundPage({ kind = 'page' }: { kind?: Kind }) {
  const navigate = useNavigate();
  const c = COPY[kind];
  // The Worker's 404 HTML already has this title, so set the default one on leaving rather than the previous one.
  useEffect(() => {
    document.title = NOT_FOUND.title;
    return () => {
      document.title = PAGE_SEO['/'].title;
    };
  }, []);
  return (
    <div className="wrap w560 nf" style={{ padding: 'clamp(48px,10vw,120px) var(--gutter) 64px', textAlign: 'center' }}>
      <NotFoundArt sign={c.sign} />
      <h1 className="display" style={{ fontWeight: 800, fontSize: 'clamp(28px,4vw,40px)', letterSpacing: '-.03em', margin: '12px 0 10px', textWrap: 'balance' }}>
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
