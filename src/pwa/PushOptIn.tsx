import { usePush } from './usePush';

/** One-tap "remind me" card under a booking confirmation (agent APP). Hidden where push isn't available or already on. */
export default function PushOptIn({ uid }: { uid: string }) {
  const p = usePush(uid);
  if (!p.available || p.denied) return null;
  if (p.enabled) {
    return (
      <div className="push-card on" role="status">
        <span className="push-ic" aria-hidden="true">🔔</span>
        <div>
          <div className="push-title">Reminders are on</div>
          <div className="push-desc">We’ll nudge you the day before and 2 hours before.</div>
        </div>
      </div>
    );
  }
  return (
    <div className="push-card">
      <span className="push-ic" aria-hidden="true">🔔</span>
      <div style={{ flex: '1 1 200px' }}>
        <div className="push-title">Get booking reminders</div>
        <div className="push-desc">A notification the day before and 2 hours before. Turn off any time in Account.</div>
        {p.error && <div className="push-msg">{p.error}</div>}
      </div>
      <button className="btn btn-teal btn-sm h44 btn-bold" disabled={p.busy} onClick={() => p.toggleReminders()}>
        {p.busy ? 'Turning on…' : 'Remind me'}
      </button>
    </div>
  );
}
