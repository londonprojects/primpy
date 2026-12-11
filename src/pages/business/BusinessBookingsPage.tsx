import BusinessNav from '../../components/BusinessNav';
import { Spinner } from '../../components/ui';
import { useVenueData } from '../../hooks/useVenueData';
import { bizStatus, STATUS_LABEL } from '../../services/businessStats';
import type { Appointment } from '../../types';
import { money } from '../../utils/format';

function dayParts(dateStr: string): { d: string; m: string } {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return { d: '?', m: '' };
  return { d: String(d.getDate()), m: d.toLocaleDateString('en-GB', { month: 'short' }) };
}

export default function BusinessBookingsPage() {
  // VENUETOOLS: shares the Calendar / Clients / Insights data so a status change shows everywhere.
  const { data, loading, error, changeStatus } = useVenueData();
  const appts = data?.appts ?? [];

  const change = async (id: string, status: Appointment['status']) => {
    try {
      await changeStatus(id, status);
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Could not update');
    }
  };

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      <h2 className="h-card" style={{ marginBottom: 14 }}>Incoming bookings</h2>

      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <div className="banner-amber">{error}</div>
      ) : appts.length === 0 ? (
        <div className="empty">
          <div className="empty-title">No bookings yet</div>
          <p>Bookings customers make for your venue will appear here.</p>
        </div>
      ) : (
        appts.map((a) => {
          const { d, m } = dayParts(a.date);
          return (
            <div key={a.id} className="card" style={{ display: 'flex', alignItems: 'center', gap: 16, padding: 16, marginBottom: 12 }}>
              <div className="biz-date">
                <div className="d">{d}</div>
                <div className="m">{m}</div>
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{a.serviceName}</div>
                <div className="muted" style={{ fontSize: 14 }}>
                  {a.time || 'Time TBC'} · {data?.profiles.get(a.userId)?.name ?? 'Customer'}
                </div>
              </div>
              <span className={`pill pill-${bizStatus(a)}`}>{STATUS_LABEL[bizStatus(a)]}</span>
              <div style={{ fontWeight: 800, minWidth: 56, textAlign: 'right' }}>{a.price > 0 ? money(a.price) : ''}</div>
              {bizStatus(a) === 'scheduled' && (
                <div className="row" style={{ gap: 6 }}>
                  <button className="btn btn-outline btn-sm h40" style={{ fontSize: 13 }} onClick={() => change(a.id, 'completed')}>
                    Complete
                  </button>
                  <button className="btn-text" style={{ fontSize: 13 }} onClick={() => change(a.id, 'no-show')}>
                    No-show
                  </button>
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
