import { useEffect, useState } from 'react';
import type { Appointment } from '../types';
import { bizStatus, durationOf, paymentText, STATUS_LABEL, treatmentsOf, type CustomerProfile } from '../services/businessStats';
import { dayParts, fmtDur, money, timeToMin } from '../utils/format';

const endTime = (a: Appointment) => {
  const e = timeToMin(a.time) + durationOf(a);
  return `${String(Math.floor(e / 60)).padStart(2, '0')}:${String(e % 60).padStart(2, '0')}`;
};

/** Side drawer (bottom sheet on phones) with one booking's details and the venue's actions. */
export default function BizBookingDrawer({
  appt,
  customer,
  onClose,
  onStatus,
  onOpenClient,
}: {
  appt: Appointment;
  customer?: CustomerProfile;
  onClose: () => void;
  onStatus: (id: string, status: Appointment['status']) => Promise<void>;
  onOpenClient?: (id: string) => void;
}) {
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const status = bizStatus(appt);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const act = async (next: Appointment['status'], confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(next);
    setErr('');
    try {
      await onStatus(appt.id, next);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not update');
    } finally {
      setBusy('');
    }
  };

  const p = dayParts(appt.date);
  return (
    <div className="biz-drawer-scrim" onClick={onClose}>
      <aside className="biz-drawer" role="dialog" aria-modal="true" aria-label="Booking details" onClick={(e) => e.stopPropagation()}>
        <div className="between" style={{ alignItems: 'flex-start' }}>
          <div>
            <span className={`pill pill-${status}`}>{STATUS_LABEL[status]}</span>
            <h2 className="h-card" style={{ marginTop: 10 }}>{customer?.name ?? 'Customer'}</h2>
          </div>
          <button className="modal-close" style={{ position: 'static' }} aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        <dl className="biz-dl">
          <dt>When</dt>
          <dd>
            {p.long}
            <br />
            {appt.time ? `${appt.time} – ${endTime(appt)} · ${fmtDur(durationOf(appt))}` : 'Time TBC'}
          </dd>
          <dt>Treatments</dt>
          <dd>
            {treatmentsOf(appt).map((t) => (
              <div key={t}>{t}</div>
            ))}
          </dd>
          <dt>Price</dt>
          <dd>{appt.price > 0 ? money(appt.price) : '—'}</dd>
          <dt>Payment</dt>
          <dd>{paymentText(appt)}</dd>
          {(customer?.phone || customer?.email) && (
            <>
              <dt>Contact</dt>
              <dd>
                {customer.phone && (
                  <div>
                    <a href={`tel:${customer.phone}`}>{customer.phone}</a>
                  </div>
                )}
                {customer.email && (
                  <div>
                    <a href={`mailto:${customer.email}`}>{customer.email}</a>
                  </div>
                )}
              </dd>
            </>
          )}
          {appt.notes && (
            <>
              <dt>Notes</dt>
              <dd style={{ whiteSpace: 'pre-wrap' }}>{appt.notes}</dd>
            </>
          )}
        </dl>

        {onOpenClient && appt.userId && (
          <button className="btn-text" style={{ marginBottom: 16 }} onClick={() => onOpenClient(appt.userId)}>
            See client history →
          </button>
        )}

        {status === 'scheduled' && (
          <div className="biz-drawer-actions">
            <button className="btn btn-teal h44" disabled={!!busy} onClick={() => act('completed')}>
              {busy === 'completed' ? 'Saving…' : 'Mark completed'}
            </button>
            <button className="btn btn-outline h44" disabled={!!busy} onClick={() => act('no-show')}>
              {busy === 'no-show' ? 'Saving…' : 'No-show'}
            </button>
            <button
              className="btn btn-danger-soft h44"
              disabled={!!busy}
              onClick={() => act('cancelled', 'Cancel this booking? The customer will see it as cancelled.')}
            >
              {busy === 'cancelled' ? 'Cancelling…' : 'Cancel booking'}
            </button>
          </div>
        )}
        {appt.amountPaid > 0 && status === 'scheduled' && (
          <p className="muted" style={{ fontSize: 13, marginTop: 10 }}>
            Paid online: cancelling here doesn’t refund the card. Refund it from Spot Slots.
          </p>
        )}
        {err && <div className="banner-amber" style={{ marginTop: 12 }}>{err}</div>}
      </aside>
    </div>
  );
}
