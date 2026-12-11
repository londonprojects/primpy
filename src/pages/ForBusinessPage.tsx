import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FOR_BUSINESS, PAGE_SEO } from '../config/siteContent';
import { FOR_BUSINESS_FAQ, FOR_BUSINESS_PERKS, FOR_BUSINESS_STEPS } from '../config/forBusiness';
import { usePageMeta } from '../hooks/usePageMeta';

/** `/for-business` — venue acquisition landing: value, pricing (placeholder), how it works, FAQ. */
export default function ForBusinessPage() {
  const navigate = useNavigate();
  const seo = PAGE_SEO['/for-business'];
  usePageMeta(seo.title, seo.description);
  const [open, setOpen] = useState<number | null>(0);

  return (
    <>
      <section className="wrap" style={{ paddingTop: 20 }}>
        <div className="home-hero">
          <div className="circle-deco home-hero-deco" />
          <div className="home-hero-main">
            <div className="eyebrow" style={{ position: 'relative', color: 'var(--teal-soft)' }}>Primpy for business</div>
            <h1 className="h-hero" style={{ position: 'relative', maxWidth: 760 }}>{FOR_BUSINESS.h1}</h1>
            <p style={{ position: 'relative', margin: 0, fontSize: 19, maxWidth: 560, lineHeight: 1.45, color: 'var(--teal-soft)' }}>{FOR_BUSINESS.intro}</p>
            <div className="row" style={{ position: 'relative', gap: 10 }}>
              <button className="btn btn-amber h52 btn-bold" style={{ padding: '0 26px' }} onClick={() => navigate('/business/signup')}>
                List your venue
              </button>
              <a className="btn h52 fb-ghost" href="#how-it-works">How it works</a>
            </div>
          </div>
        </div>
      </section>

      <section className="wrap" style={{ paddingTop: 48 }}>
        <div className="fb-perks">
          {FOR_BUSINESS_PERKS.map((p) => (
            <div key={p.title} className="card card-pad fb-perk">
              <span className="fb-tick" aria-hidden="true">✓</span>
              <h2 className="h-card" style={{ fontSize: 19, margin: '0 0 6px' }}>{p.title}</h2>
              <p className="muted" style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>{p.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="wrap" style={{ paddingTop: 48 }} aria-labelledby="fb-pricing">
        <div className="fb-pricing card card-pad-lg">
          <div>
            <div className="eyebrow" style={{ color: 'var(--teal)' }}>Pricing</div>
            <h2 id="fb-pricing" className="h-section" style={{ margin: '6px 0 10px' }}>One fair, flat fee. No new-client commission.</h2>
            {/* TODO(owner-pricing): replace the placeholder in src/config/siteContent.ts (FOR_BUSINESS.pricingPlaceholder). */}
            <p className="fb-placeholder" data-placeholder="pricing">{FOR_BUSINESS.pricingPlaceholder}</p>
          </div>
          <ul className="gate-perks" style={{ margin: 0 }}>
            <li><span className="gate-tick" aria-hidden="true">✓</span>No commission on clients we send you</li>
            <li><span className="gate-tick" aria-hidden="true">✓</span>Online booking with real availability</li>
            <li><span className="gate-tick" aria-hidden="true">✓</span>Deposits and card payments</li>
            <li><span className="gate-tick" aria-hidden="true">✓</span>Email alerts for every booking</li>
          </ul>
        </div>
      </section>

      <section className="wrap" style={{ paddingTop: 56 }} id="how-it-works" aria-labelledby="fb-how">
        <h2 id="fb-how" className="h-section" style={{ marginBottom: 20 }}>How it works</h2>
        <ol className="fb-steps">
          {FOR_BUSINESS_STEPS.map((s, i) => (
            <li key={s.title} className="fb-step">
              <span className="fb-step-n" aria-hidden="true">{i + 1}</span>
              <div>
                <strong>{s.title}</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 15 }}>{s.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="wrap w880" style={{ paddingTop: 56 }} aria-labelledby="fb-faq">
        <h2 id="fb-faq" className="h-section" style={{ marginBottom: 16 }}>Questions</h2>
        <div className="card fb-faq">
          {FOR_BUSINESS_FAQ.map((f, i) => (
            <div key={f.q} className="fb-faq-item">
              <button className="fb-faq-q" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>
                <span>{f.q}</span>
                <span aria-hidden="true">{open === i ? '−' : '+'}</span>
              </button>
              {open === i && <p className={`fb-faq-a${f.a === FOR_BUSINESS.pricingPlaceholder ? ' fb-placeholder' : ''}`}>{f.a}</p>}
            </div>
          ))}
        </div>
      </section>

      <section className="wrap" style={{ paddingTop: 56, paddingBottom: 80 }}>
        <div style={{ background: 'var(--amber)', borderRadius: 28, padding: 'clamp(24px,5vw,48px)', display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px' }}>
            <h2 className="display" style={{ fontWeight: 800, fontSize: 'clamp(28px,4vw,44px)', letterSpacing: '-.03em', lineHeight: 1, margin: 0 }}>
              Ready for more clients?
            </h2>
            <p style={{ margin: '10px 0 0', fontSize: 16, color: '#3d2c00' }}>
              Already listed on Primpy? Find your venue and tap “Claim it”.
            </p>
          </div>
          <div className="row" style={{ gap: 10 }}>
            <button className="btn btn-ink h52 btn-bold" onClick={() => navigate('/business/signup')}>
              Create a business account
            </button>
            <Link className="btn h52" style={{ border: '1px solid var(--ink)', background: 'transparent', display: 'inline-flex', alignItems: 'center' }} to="/search">
              Find my venue
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}
