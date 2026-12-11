import { useEffect, useState } from 'react';
import { LOYALTY, nextReward } from '../config/loyalty';
import {
  fetchLoyaltyAccount,
  fetchMyReferral,
  REDEMPTION_AVAILABLE,
  referralLink,
  type LoyaltyAccount,
  type LoyaltyActivity,
  type ReferralInfo,
} from '../services/loyalty';
import { money } from '../utils/format';

/* Primpy Rewards + Refer a friend cards for /account/payments (agent LOYALTY). */

const pence = (p: number) => money(p / 100);
const fmt = (n: number) => n.toLocaleString('en-GB');

function activityText(a: LoyaltyActivity): { what: string; amount: string; plus: boolean } {
  if (a.creditPence) return { what: a.label || 'Referral credit', amount: `${a.creditPence > 0 ? '+' : '−'}${pence(Math.abs(a.creditPence))}`, plus: a.creditPence > 0 };
  const pts = a.points ?? 0;
  const what =
    a.type === 'reverse' ? `Cancelled · ${a.label}` : a.type === 'redeem' ? `Redeemed · ${a.label}` : a.label || 'Booking';
  return { what, amount: `${pts > 0 ? '+' : '−'}${fmt(Math.abs(pts))} pts`, plus: pts > 0 };
}

const shortDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

export function RewardsCard({ userId }: { userId: string }) {
  const [acc, setAcc] = useState<LoyaltyAccount | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetchLoyaltyAccount(userId)
      .then((a) => live && setAcc(a))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [userId]);

  const points = acc?.points ?? 0;
  const target = nextReward(points);
  const pct = Math.min(100, Math.round((points / target.points) * 100));
  const toGo = Math.max(0, target.points - points);
  const rewards = [...LOYALTY.rewards].sort((a, b) => a.points - b.points);

  return (
    <div className="card card-pad" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
        <h2 className="h-card">Primpy Rewards</h2>
        <span className="display" style={{ fontWeight: 800, fontSize: 32 }} aria-live="polite">
          {acc ? fmt(points) : '–'} <span style={{ fontSize: 16, fontWeight: 700 }}>pts</span>
        </span>
      </div>
      {failed && <p className="muted" style={{ fontSize: 14, margin: '6px 0 0' }}>We couldn’t load your points just now.</p>}

      <div style={{ marginTop: 14 }}>
        <div
          role="progressbar"
          aria-label={`Progress to a ${pence(target.valuePence)} voucher`}
          aria-valuemin={0}
          aria-valuemax={target.points}
          aria-valuenow={Math.min(points, target.points)}
          style={{ height: 10, borderRadius: 999, background: 'var(--hair)', overflow: 'hidden' }}
        >
          <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, background: 'linear-gradient(90deg,var(--teal),var(--amber))', transition: 'width .4s' }} />
        </div>
        <div className="muted" style={{ fontSize: 14, marginTop: 8 }}>
          {toGo > 0 ? (
            <>
              <b style={{ color: 'var(--ink)' }}>{fmt(toGo)} points</b> to a {pence(target.valuePence)} voucher
            </>
          ) : (
            <>You’ve got enough for a {pence(target.valuePence)} voucher</>
          )}
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        {rewards.map((r) => {
          const enough = points >= r.points;
          return (
            <div key={r.id} className="row" style={{ padding: '12px 0', borderTop: '1px solid var(--hair)', flexWrap: 'nowrap' }}>
              <span aria-hidden="true" style={{ flex: '0 0 auto', width: 42, height: 42, borderRadius: 12, background: enough ? 'var(--amber)' : 'var(--amber-soft)', color: 'var(--ink)', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 14 }}>
                {pence(r.valuePence).replace('.00', '')}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{pence(r.valuePence)} voucher</div>
                <div className="muted" style={{ fontSize: 13 }}>{fmt(r.points)} points</div>
              </div>
              {/* TODO(spotslots-voucher): enable and call redeemReward() from services/loyalty.ts. */}
              <button className="btn btn-outline btn-sm" disabled={!REDEMPTION_AVAILABLE || !enough} title="Coming soon" style={{ flex: '0 0 auto', fontSize: 14, padding: '0 14px', height: 38, opacity: 0.7 }}>
                {REDEMPTION_AVAILABLE ? 'Redeem' : 'Coming soon'}
              </button>
            </div>
          );
        })}
      </div>

      <div className="banner-teal" style={{ marginTop: 10 }}>
        <b>How to earn:</b> {LOYALTY.pointsPerPoundPrepaid} points per £1 when you pay online by card, {LOYALTY.pointsPerPoundVenue} point per £1 when you pay at the venue. Points land after your appointment.
      </div>

      {acc && acc.recent.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="eyebrow muted" style={{ marginBottom: 4 }}>Recent activity</div>
          {acc.recent.slice(0, 6).map((a) => {
            const t = activityText(a);
            return (
              <div key={a.id} className="row" style={{ padding: '10px 0', borderTop: '1px solid var(--hair)', flexWrap: 'nowrap', fontSize: 14 }}>
                <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.what}</div>
                <span className="muted" style={{ flex: '0 0 auto', fontSize: 13 }}>{shortDate(a.createdAt)}</span>
                <span style={{ flex: '0 0 auto', fontWeight: 700, color: t.plus ? 'var(--teal-dark)' : 'var(--danger)' }}>{t.amount}</span>
              </div>
            );
          })}
        </div>
      )}
      {acc && acc.recent.length === 0 && (
        <p className="muted" style={{ fontSize: 14, margin: '14px 0 0' }}>Your points will show here after your first appointment.</p>
      )}
    </div>
  );
}

export function ReferCard() {
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    fetchMyReferral()
      .then((r) => live && setInfo(r))
      .catch(() => live && setError('Your invite code isn’t ready yet — try again later.'));
    return () => {
      live = false;
    };
  }, []);

  const reward = pence(info?.rewardPence ?? LOYALTY.referralCreditPence);
  const link = info ? referralLink(info.code) : '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setMsg('Link copied');
    } catch {
      setMsg(link);
    }
  };
  const share = async () => {
    const text = `Book beauty & wellness on Primpy — we both get ${reward} credit after your first booking.`;
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Primpy', text, url: link });
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
      }
    }
    await copy();
  };

  return (
    <div className="card card-pad" style={{ marginBottom: 16 }}>
      <h2 className="h-card">Refer a friend</h2>
      <p className="muted" style={{ fontSize: 15, margin: '6px 0 14px' }}>
        Give a friend {reward}, get {reward}. You both get credit once their first booking is done.
      </p>
      {error && <p className="muted" style={{ fontSize: 14 }}>{error}</p>}
      {!error && (
        <>
          <div className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
            <div className="input h50" aria-label="Your invite code" style={{ flex: '1 1 0', minWidth: 0, width: 'auto', display: 'flex', alignItems: 'center', fontWeight: 800, letterSpacing: '0.18em', fontSize: 18 }}>
              {info?.code ?? '······'}
            </div>
            <button className="btn btn-ink btn-sm h50 btn-bold" style={{ padding: '0 16px', fontSize: 15, flex: '0 0 auto' }} disabled={!info} onClick={share}>
              Share link
            </button>
            <button className="btn btn-outline btn-sm h50" style={{ padding: '0 14px', fontSize: 15, flex: '0 0 auto' }} disabled={!info} onClick={copy}>
              Copy
            </button>
          </div>
          <div className="ok-msg" style={{ marginTop: 8, wordBreak: 'break-all' }} aria-live="polite">{msg}</div>
          <div className="row" style={{ gap: 24, marginTop: 6, fontSize: 14 }}>
            <div>
              <div className="display" style={{ fontWeight: 800, fontSize: 24 }}>{info?.referralCount ?? 0}</div>
              <div className="muted">friends joined</div>
            </div>
            <div>
              <div className="display" style={{ fontWeight: 800, fontSize: 24 }}>{info?.referralRewardedCount ?? 0}</div>
              <div className="muted">booked</div>
            </div>
            <div>
              <div className="display" style={{ fontWeight: 800, fontSize: 24 }}>{pence(info?.creditPence ?? 0)}</div>
              <div className="muted">credit</div>
            </div>
          </div>
          {/* TODO(spotslots-voucher): spending credit at checkout goes through redeemReward() too. */}
          <p className="muted" style={{ fontSize: 13, margin: '12px 0 0' }}>Using credit at checkout is coming soon.</p>
        </>
      )}
    </div>
  );
}
