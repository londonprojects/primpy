import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useUserData } from '../context/UserDataContext';
import { giftBalance, redeemGiftCard, saveCards, savedCards } from '../services/stubs';
import { BackLink, LoginGate, Spinner } from '../components/ui';
import { ReferCard, RewardsCard } from '../components/RewardsCards'; // LOYALTY agent
import { displayStatus } from '../utils/booking';
import { dayParts, money } from '../utils/format';
import { ONLINE_PAYMENTS } from '../config/payments';
import { cardSetupSecret, listCards, removeCard, type SavedCard } from '../services/payments';
import StripeForm from '../components/StripeForm';

/**
 * Payment & receipts. Rewards + Refer a friend are real (agent LOYALTY; redemption waits on Spot
 * Slots vouchers). Cards and gift balance are stubs; the saved-cards section is being dropped
 * (all card payments go through Spot Slots checkout).
 */
export default function WalletPage() {
  const { user, loading } = useAuth();
  const { bookings } = useUserData();
  const navigate = useNavigate();
  const [cards, setCards] = useState(() => (user ? savedCards(user.id) : { cards: [], defaultId: null }));
  const [balance, setBalance] = useState(() => (user ? giftBalance(user.id) : 0));
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');

  if (loading) return <Spinner />;
  if (!user)
    return (
      <div className="wrap w780 page">
        <LoginGate
          title="Payment & receipts"
          text="Log in to manage how you pay."
          perks={['Earn Primpy Rewards points on every booking', 'Find receipts for every booking', 'Invite friends and you both get credit']}
        />
      </div>
    );

  const setAndSave = (next: typeof cards) => {
    setCards(next);
    saveCards(user.id, next);
  };

  const redeem = async () => {
    setMsg('');
    try {
      const next = await redeemGiftCard(user.id, code);
      setBalance(next);
      setCode('');
      setMsg(`${money(next - balance)} added to your balance`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Enter a valid code');
    }
  };

  const receipts = bookings.filter((b) => b.status !== 'cancelled');

  return (
    <div className="wrap w780 page">
      <BackLink onClick={() => navigate('/account')}>Account</BackLink>
      <h1 className="h-page" style={{ margin: '14px 0 24px' }}>Payment &amp; receipts</h1>

      {/* LOYALTY agent: points + referrals */}
      <RewardsCard userId={user.id} />
      <ReferCard />

      {ONLINE_PAYMENTS ? <StripeCards /> : (
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div className="between" style={{ marginBottom: 10 }}>
          <h2 className="h-card">Cards</h2>
          {/* TODO(backend): open a Stripe SetupIntent to add a real card. */}
          <button
            className="btn-text"
            style={{ padding: '8px 0', fontSize: 14, fontWeight: 700 }}
            onClick={() =>
              import.meta.env.DEV
                ? setAndSave({ ...cards, cards: [...cards.cards, { id: `c${Date.now()}`, last4: String(1000 + Math.floor(Math.random() * 9000)), exp: '11/29' }] })
                : setMsg('Cards are saved when you pay for a booking.')
            }
          >
            Add card
          </button>
        </div>
        {cards.cards.length === 0 && <p className="muted" style={{ margin: '6px 0', fontSize: 14 }}>No saved cards yet.</p>}
        {cards.cards.map((c) => (
          <div key={c.id} className="row" style={{ padding: '12px 0', borderTop: '1px solid var(--hair)' }}>
            <span style={{ width: 42, height: 28, borderRadius: 6, background: 'var(--ink)', flex: '0 0 auto' }} />
            <div style={{ flex: '1 1 140px' }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>•••• {c.last4}</div>
              <div className="muted" style={{ fontSize: 13 }}>Expires {c.exp}</div>
            </div>
            {c.id === cards.defaultId ? (
              <span className="status-pill" style={{ background: 'var(--teal-soft)', color: 'var(--teal-dark)' }}>Default</span>
            ) : (
              <button className="btn-text" style={{ padding: 8, fontSize: 14, fontWeight: 700 }} onClick={() => setAndSave({ ...cards, defaultId: c.id })}>
                Make default
              </button>
            )}
            <button
              className="btn-text"
              style={{ padding: 8, fontSize: 14, color: 'var(--danger)' }}
              onClick={() => {
                const rest = cards.cards.filter((x) => x.id !== c.id);
                setAndSave({ cards: rest, defaultId: cards.defaultId === c.id ? (rest[0]?.id ?? null) : cards.defaultId });
              }}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      )}

      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
          <h2 className="h-card">Gift card balance</h2>
          <span className="display" style={{ fontWeight: 800, fontSize: 32 }}>{money(balance)}</span>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <input className="input h50" value={code} onChange={(e) => { setCode(e.target.value); setMsg(''); }} placeholder="Gift card code" style={{ flex: '1 1 200px', width: 'auto', textTransform: 'uppercase' }} />
          <button className="btn btn-ink btn-sm h50 btn-bold" style={{ padding: '0 20px', fontSize: 15 }} onClick={redeem}>
            Redeem
          </button>
        </div>
        <div className="ok-msg" style={{ marginTop: 8 }}>{msg}</div>
      </div>

      <div className="card card-pad">
        <h2 className="h-card" style={{ marginBottom: 6 }}>Receipts</h2>
        {receipts.length === 0 && <p className="muted" style={{ margin: '6px 0', fontSize: 14 }}>Receipts for your bookings appear here.</p>}
        {receipts.map((b) => {
          const p = dayParts(b.date);
          const done = displayStatus(b) === 'completed';
          return (
            <button key={b.id} onClick={() => navigate(`/booking/${b.id}`)} className="row" style={{ width: '100%', flexWrap: 'nowrap', padding: '14px 0', border: 0, borderTop: '1px solid var(--hair)', background: 'none', textAlign: 'left', color: 'var(--ink)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{b.serviceName}</div>
                <div className="muted" style={{ fontSize: 13 }}>
                  {b.barberName} · {p.dnum} {p.mon} · {done ? (b.amountPaid >= b.price ? 'Paid online' : 'Paid at venue') : 'Upcoming'}
                </div>
              </div>
              <span style={{ fontWeight: 700 }}>{money(b.price)}</span>
              <span className="muted">›</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Saved cards on the customer's Stripe customer (primpy_savedCards). Shown when card payments are on. */
function StripeCards() {
  const [cards, setCards] = useState<SavedCard[] | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = () =>
    listCards()
      .then(setCards)
      .catch((e) => {
        setCards([]);
        setMsg(e instanceof Error ? e.message : 'Could not load your cards.');
      });
  useEffect(() => {
    void load();
  }, []);

  const add = async () => {
    setBusy(true);
    setMsg('');
    try {
      setSecret(await cardSetupSecret());
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not add a card.');
    }
    setBusy(false);
  };

  const remove = async (id: string) => {
    setBusy(true);
    setMsg('');
    try {
      await removeCard(id);
      setCards((c) => (c ?? []).filter((x) => x.id !== id));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Could not remove that card.');
    }
    setBusy(false);
  };

  return (
    <div className="card card-pad" style={{ marginBottom: 16 }}>
      <div className="between" style={{ marginBottom: 10 }}>
        <h2 className="h-card">Cards</h2>
        {!secret && (
          <button className="btn-text" style={{ padding: '8px 0', fontSize: 14, fontWeight: 700 }} disabled={busy} onClick={add}>
            Add card
          </button>
        )}
      </div>
      {cards === null && <p className="muted" style={{ margin: '6px 0', fontSize: 14 }}>Loading…</p>}
      {cards?.length === 0 && !secret && <p className="muted" style={{ margin: '6px 0', fontSize: 14 }}>No saved cards yet.</p>}
      {cards?.map((c) => (
        <div key={c.id} className="row" style={{ padding: '12px 0', borderTop: '1px solid var(--hair)' }}>
          <span style={{ width: 42, height: 28, borderRadius: 6, background: 'var(--ink)', flex: '0 0 auto' }} />
          <div style={{ flex: '1 1 140px' }}>
            <div style={{ fontWeight: 700, fontSize: 15, textTransform: 'capitalize' }}>{c.brand} •••• {c.last4}</div>
            {c.exp && <div className="muted" style={{ fontSize: 13 }}>Expires {c.exp}</div>}
          </div>
          <button className="btn-text" style={{ padding: 8, fontSize: 14, color: 'var(--danger)' }} disabled={busy} onClick={() => remove(c.id)}>
            Remove
          </button>
        </div>
      ))}
      {secret && (
        <div style={{ borderTop: '1px solid var(--hair)', paddingTop: 14 }}>
          <StripeForm
            clientSecret={secret}
            kind="setup"
            cta="Save card"
            onDone={() => {
              setSecret('');
              setMsg('Card saved.');
              void load();
            }}
            onCancel={() => setSecret('')}
          />
        </div>
      )}
      <div className="ok-msg" style={{ marginTop: 8 }}>{msg}</div>
    </div>
  );
}
