import type { CSSProperties } from 'react';
import { LOYALTY, pointsFor } from '../config/loyalty';

/**
 * "Earn 135 points" line for the booking panel / floating bar (agent LOYALTY).
 * `amount` = booking total in £; `prepaid` = paying online by card (deposit or in full) —
 * for a deposit pass the deposit as `prepaidAmount` and the full total as `amount`.
 */
export default function PointsHint({
  amount,
  prepaid = false,
  prepaidAmount,
  style,
}: {
  amount: number;
  prepaid?: boolean;
  prepaidAmount?: number;
  style?: CSSProperties;
}) {
  const online = prepaid ? Math.min(prepaidAmount ?? amount, amount) : 0;
  const pts = pointsFor(online, true) + pointsFor(Math.max(0, amount - online), false);
  if (pts <= 0) return null;
  return (
    <div className="points-hint" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 700, color: 'var(--teal-dark)', ...style }}>
      <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: '50%', background: 'var(--amber)', color: 'var(--ink)', display: 'inline-grid', placeItems: 'center', fontSize: 11, fontWeight: 800 }}>★</span>
      Earn {pts.toLocaleString('en-GB')} points
      {!prepaid && <span className="muted" style={{ fontWeight: 600 }}>· {LOYALTY.pointsPerPoundPrepaid}× when you pay by card</span>}
    </div>
  );
}
