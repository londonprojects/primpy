import { ToggleRow } from '../components/ui';
import { usePush } from './usePush';

/** "Push notifications" card for AccountPage (agent APP). Renders nothing where push isn't available. */
export default function PushSettings({ uid }: { uid: string }) {
  const p = usePush(uid);
  if (!p.available) return null;
  const guard = (f: () => unknown) => () => {
    if (!p.busy) f();
  };
  return (
    <div className="card card-pad-lg" style={{ marginBottom: 16 }}>
      <h2 className="h-card" style={{ marginBottom: 6 }}>Push notifications</h2>
      <ToggleRow
        label="Booking reminders"
        desc="On this device, the day before and 2 hours before"
        on={p.enabled}
        onToggle={guard(p.toggleReminders)}
      />
      <ToggleRow
        label="Last-minute deals"
        desc="When a venue you’ve booked with frees up a slot"
        on={p.marketing}
        last
        onToggle={guard(p.toggleMarketing)}
      />
      {(p.error || (p.denied && !p.enabled)) && (
        <p className="push-msg" role="status">
          {p.error || 'Notifications are blocked for this site. Allow them in your browser settings to turn reminders on.'}
        </p>
      )}
    </div>
  );
}
