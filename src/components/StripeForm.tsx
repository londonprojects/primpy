import { useEffect, useState, type FormEvent } from 'react';
import type { Stripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { getStripe } from '../services/payments';

/**
 * Stripe's Payment Element for one PaymentIntent (`kind: 'payment'`) or SetupIntent
 * (`kind: 'setup'`). Card details go straight to Stripe; Primpy never sees them.
 * Only methods that finish on the page are offered (the server sets allow_redirects: never).
 */
export default function StripeForm(props: { clientSecret: string; kind: 'payment' | 'setup'; cta: string; onDone: () => void; onCancel?: () => void }) {
  const [stripe, setStripe] = useState<Stripe | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    getStripe()
      .then((s) => live && setStripe(s))
      .catch(() => live && setStripe(null));
    return () => {
      live = false;
    };
  }, []);
  if (stripe === undefined) return <div className="muted" style={{ fontSize: 14 }}>Loading secure card form…</div>;
  if (stripe === null) return <div className="err">Card payments aren’t available right now.</div>;
  return (
    <Elements
      stripe={stripe}
      options={{
        clientSecret: props.clientSecret,
        appearance: { theme: 'stripe', variables: { colorPrimary: '#0f766e', borderRadius: '12px', fontFamily: 'Figtree, system-ui, sans-serif' } },
      }}
    >
      <Inner {...props} />
    </Elements>
  );
}

function Inner({ kind, cta, onDone, onCancel }: { kind: 'payment' | 'setup'; cta: string; onDone: () => void; onCancel?: () => void }) {
  const stripe = useStripe();
  const elements = useElements();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements || busy) return;
    setBusy(true);
    setError('');
    const res =
      kind === 'payment'
        ? await stripe.confirmPayment({ elements, redirect: 'if_required' })
        : await stripe.confirmSetup({ elements, redirect: 'if_required' });
    if (res.error) {
      setError(res.error.message || 'Your card was declined.');
      setBusy(false);
      return;
    }
    onDone();
  };

  return (
    <form onSubmit={submit}>
      <PaymentElement options={{ layout: 'tabs' }} />
      {error && <div className="err">{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
        {onCancel && (
          <button type="button" className="btn btn-outline h48" style={{ flex: 1, fontSize: 15 }} disabled={busy} onClick={onCancel}>
            Back
          </button>
        )}
        <button type="submit" className="btn btn-teal h48 btn-bold" style={{ flex: 2, fontSize: 15 }} disabled={!stripe || busy}>
          {busy ? 'Checking card…' : cta}
        </button>
      </div>
    </form>
  );
}

/** Confirm a PaymentIntent that already has a saved card attached (3-D Secure pops up if needed). */
export async function confirmWithSavedCard(clientSecret: string): Promise<void> {
  const stripe = await getStripe();
  if (!stripe) throw new Error('Card payments aren’t available right now.');
  const res = await stripe.confirmCardPayment(clientSecret);
  if (res.error) throw new Error(res.error.message || 'Your card was declined.');
}
