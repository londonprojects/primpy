import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import BusinessNav from '../../components/BusinessNav';
import { Spinner } from '../../components/ui';
import {
  fetchVenuePayout,
  formatMoney,
  openVenuePayoutDashboard,
  payoutSetupState,
  startVenuePayoutSetup,
  type VenuePayout,
} from '../../services/business';
import { ONLINE_PAYMENTS } from '../../config/payments';
import { primpyPayoutLink, primpyPayoutStatus, type PrimpyPayoutAccount } from '../../services/payments';
import { VENUE_PLAN_KEY, isSubscribed, venuePlan, venuePlanReady, type PlanState } from '../../services/venuePlan';
import { money } from '../../utils/format';

const RETURN_NOTES: Record<string, string> = {
  done: 'Thanks. Stripe is checking your details; this page shows where it stands.',
  expired: 'That Stripe link expired. Press the button to carry on where you left off.',
};

/**
 * Business dashboard → Payouts. Customers pay by card on Primpy (through Spot
 * Slots); the venue's share waits there and is paid to the venue's own Stripe
 * account once it has set one up.
 */
export default function BusinessPayoutsPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const [payout, setPayout] = useState<VenuePayout | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(RETURN_NOTES[params.get('stripe') ?? ''] ?? '');

  useEffect(() => {
    if (!user) return;
    let live = true;
    fetchVenuePayout()
      .then((p) => live && setPayout(p))
      .catch((e) => live && setMsg(e instanceof Error ? e.message : 'Could not load payouts.'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [user]);

  const setup = async () => {
    setBusy(true);
    setMsg('');
    try {
      const { url } = await startVenuePayoutSetup();
      window.location.assign(url);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not open Stripe.');
      setBusy(false);
    }
  };

  const dashboard = async () => {
    setBusy(true);
    setMsg('');
    try {
      const url = await openVenuePayoutDashboard();
      if (url) window.location.assign(url);
      else {
        setMsg('There’s no Stripe dashboard in test mode.');
        setBusy(false);
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not open Stripe.');
      setBusy(false);
    }
  };

  const state = payoutSetupState(payout);
  const cur = payout?.currency ?? 'gbp';

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      {loading ? (
        <Spinner />
      ) : (
        <div className="card card-pad-lg">
          <div className="between" style={{ marginBottom: 10 }}>
            <h2 className="h-card" style={{ margin: 0 }}>Payouts</h2>
            {payout?.testMode ? <span className="spot-status draft" style={{ flexBasis: 'auto' }}>Test mode</span> : null}
          </div>
          <p className="muted" style={{ marginTop: 0 }}>
            Customers pay by card when they book. You get {payout?.sharePercent ?? 85}% of each booking after fees,
            paid to your own Stripe account after the appointment has taken place.
          </p>

          <div className={`spot-status ${state.tone}`} style={{ margin: '14px 0' }}>{state.text}</div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,200px),1fr))', gap: 14, margin: '6px 0 18px' }}>
            <div>
              <div className="muted" style={{ fontSize: 13 }}>Waiting to be paid</div>
              <div style={{ fontWeight: 700, fontSize: 22 }}>{formatMoney(payout?.waitingCents ?? 0, cur)}</div>
              {payout && payout.readyCount + payout.upcomingCount > 0 ? (
                <div className="muted" style={{ fontSize: 13 }}>
                  {payout.readyCount} done · {payout.upcomingCount} upcoming
                </div>
              ) : null}
            </div>
            <div>
              <div className="muted" style={{ fontSize: 13 }}>Paid to you so far</div>
              <div style={{ fontWeight: 700, fontSize: 22 }}>{formatMoney(payout?.paidCents ?? 0, cur)}</div>
              {payout?.lastPaidAt ? (
                <div className="muted" style={{ fontSize: 13 }}>Last paid {new Date(payout.lastPaidAt).toLocaleDateString('en-GB')}</div>
              ) : null}
            </div>
          </div>

          <div className="row" style={{ gap: 10 }}>
            {state.action ? (
              <button className="btn btn-teal btn-sm h48 btn-bold" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy} onClick={setup}>
                {busy ? 'Opening Stripe…' : state.action}
              </button>
            ) : payout && !payout.testMode ? (
              <button className="btn btn-outline btn-sm h48" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy} onClick={dashboard}>
                {busy ? 'Opening Stripe…' : 'Open Stripe dashboard'}
              </button>
            ) : null}
            <span className="ok-msg">{msg}</span>
          </div>
          <p className="muted" style={{ fontSize: 13, marginTop: 16, marginBottom: 0 }}>
            Stripe asks for your bank account and ID on its own secure page. Primpy never sees your bank details.
          </p>
        </div>
      )}
      {ONLINE_PAYMENTS && <PrimpyPayoutsCard note={PRIMPY_RETURN_NOTES[params.get('primpyStripe') ?? ''] ?? ''} />}
      {venuePlanReady() && <VenuePlanCard />}
    </div>
  );
}

const PRIMPY_RETURN_NOTES: Record<string, string> = {
  done: 'Thanks. Stripe is checking your details.',
  expired: 'That Stripe link expired. Press the button to carry on.',
};

/**
 * Deposits and card payments taken on Primpy itself (Stripe test mode). Paid to the venue's
 * Primpy Stripe Express account after each appointment. Spot Slots bookings above are unchanged.
 */
function PrimpyPayoutsCard({ note }: { note: string }) {
  const [acct, setAcct] = useState<PrimpyPayoutAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(note);

  useEffect(() => {
    let live = true;
    primpyPayoutStatus()
      .then((a) => live && setAcct(a))
      .catch((e) => live && setMsg(e instanceof Error ? e.message : 'Could not load payouts.'));
    return () => {
      live = false;
    };
  }, []);

  const open = async (action: 'setup' | 'dashboard') => {
    setBusy(true);
    setMsg('');
    try {
      window.location.assign(await primpyPayoutLink(action));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not open Stripe.');
      setBusy(false);
    }
  };

  const ready = acct?.transfersActive;
  return (
    <div className="card card-pad-lg" style={{ marginTop: 16 }}>
      <div className="between" style={{ marginBottom: 10 }}>
        <h2 className="h-card" style={{ margin: 0 }}>Deposits &amp; card payments on Primpy</h2>
        <span className="spot-status draft" style={{ flexBasis: 'auto' }}>Test mode</span>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        When clients pay a deposit or in full on Primpy, your share is sent to your Stripe account the day after the
        appointment. If a client cancels late, you keep what they paid.
      </p>
      {acct && (
        <div className={`spot-status ${ready ? 'on' : 'draft'}`} style={{ margin: '14px 0' }}>
          {ready ? 'Payouts are set up.' : acct.connected ? 'Stripe still needs a few details.' : 'Set up payouts to receive card payments.'}
        </div>
      )}
      {acct && (
        <div className="row" style={{ gap: 24, margin: '6px 0 18px' }}>
          <div>
            <div className="muted" style={{ fontSize: 13 }}>Waiting for your payout account</div>
            <div style={{ fontWeight: 700, fontSize: 22 }}>{money(acct.owed)}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 13 }}>Paid to you so far</div>
            <div style={{ fontWeight: 700, fontSize: 22 }}>{money(acct.paidOut)}</div>
          </div>
        </div>
      )}
      <div className="row" style={{ gap: 10 }}>
        {acct && !ready && (
          <button className="btn btn-teal btn-sm h48 btn-bold" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy} onClick={() => open('setup')}>
            {busy ? 'Opening Stripe…' : acct.connected ? 'Finish payout setup' : 'Set up payouts'}
          </button>
        )}
        {acct?.connected && ready && (
          <button className="btn btn-outline btn-sm h48" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy} onClick={() => open('dashboard')}>
            {busy ? 'Opening Stripe…' : 'Open Stripe dashboard'}
          </button>
        )}
        <span className="ok-msg">{msg}</span>
      </div>
    </div>
  );
}

/** The venue's Primpy plan, sold through the shared stripe-kit Worker (src/services/venuePlan.ts). */
function VenuePlanCard() {
  const [plan, setPlan] = useState<PlanState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    let live = true;
    venuePlan
      .getPlan()
      .then((p) => live && setPlan(p))
      .catch((e) => live && setMsg(e instanceof Error ? e.message : 'Could not load your plan.'));
    return () => {
      live = false;
    };
  }, []);

  const go = async () => {
    setBusy(true);
    setMsg('');
    try {
      window.location.assign(isSubscribed(plan) ? await venuePlan.portalUrl() : await venuePlan.checkoutUrl(VENUE_PLAN_KEY));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not open Stripe.');
      setBusy(false);
    }
  };

  return (
    <div className="card card-pad-lg" style={{ marginTop: 16 }}>
      <h2 className="h-card" style={{ marginTop: 0 }}>Your Primpy plan</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        {isSubscribed(plan)
          ? `You’re on the ${plan!.plan} plan${plan!.cancelAtPeriodEnd ? ' (ends at the end of this period)' : ''}.`
          : 'You’re on the free plan.'}
      </p>
      <div className="row" style={{ gap: 10 }}>
        <button className="btn btn-teal btn-sm h48 btn-bold" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy || !plan} onClick={go}>
          {busy ? 'Opening Stripe…' : isSubscribed(plan) ? 'Manage billing' : 'Upgrade'}
        </button>
        <span className="ok-msg">{msg}</span>
      </div>
    </div>
  );
}
