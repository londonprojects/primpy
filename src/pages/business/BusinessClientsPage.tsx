import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import BusinessNav from '../../components/BusinessNav';
import BizBookingDrawer from '../../components/BizBookingDrawer';
import { BackLink, Spinner } from '../../components/ui';
import { useVenueData } from '../../hooks/useVenueData';
import { bizStatus, deriveClients, searchClients, STATUS_LABEL, type Client } from '../../services/businessStats';
import { dayParts, money, todayISO } from '../../utils/format';

const short = (d: string | null) => {
  if (!d) return '—';
  const p = dayParts(d);
  return `${p.dnum} ${p.mon} ${d.slice(2, 4)}`;
};

function ClientDetail({ c, onBack, onOpen }: { c: Client; onBack: () => void; onOpen: (id: string) => void }) {
  return (
    <div>
      <BackLink onClick={onBack}>All clients</BackLink>
      <div className="card card-pad-lg" style={{ margin: '12px 0 16px' }}>
        <h2 className="h-card">{c.name}</h2>
        <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>
          {c.phone && (
            <a href={`tel:${c.phone}`} style={{ marginRight: 14 }}>
              {c.phone}
            </a>
          )}
          {c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}
          {!c.phone && !c.email && 'No contact details on file'}
        </div>
        <div className="stat-grid" style={{ marginTop: 16, marginBottom: 0 }}>
          <div className="stat">
            <div className="k">Visits</div>
            <div className="v">{c.visits}</div>
            <div className="d">{c.upcoming ? `${c.upcoming} upcoming` : 'none upcoming'}</div>
          </div>
          <div className="stat">
            <div className="k">Total spent</div>
            <div className="v">{money(c.spent)}</div>
            <div className="d">{c.visits ? `${money(c.spent / c.visits)} a visit` : '—'}</div>
          </div>
          <div className="stat">
            <div className="k">Last visit</div>
            <div className="v" style={{ fontSize: 22 }}>{short(c.lastVisit)}</div>
            <div className="d">{c.nextVisit ? `Next ${short(c.nextVisit)}` : ''}</div>
          </div>
          <div className="stat">
            <div className="k">No-shows</div>
            <div className="v">{c.noShows}</div>
            <div className="d">{c.cancelled} cancelled</div>
          </div>
        </div>
      </div>
      <h3 style={{ fontSize: 16, fontWeight: 800, margin: '0 0 10px' }}>History</h3>
      {c.bookings.map((a) => {
        const s = bizStatus(a);
        const p = dayParts(a.date);
        return (
          <button key={a.id} className={`agenda-row s-${s}`} onClick={() => onOpen(a.id)}>
            <span className="tm" style={{ minWidth: 88 }}>
              {p.dnum} {p.mon} {a.date.slice(0, 4)}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontWeight: 700 }}>{a.serviceName}</span>
              <span className="muted" style={{ fontSize: 13 }}>{a.time}</span>
            </span>
            <span className={`pill pill-${s}`}>{STATUS_LABEL[s]}</span>
            <strong style={{ minWidth: 48, textAlign: 'right' }}>{a.price > 0 ? money(a.price) : ''}</strong>
          </button>
        );
      })}
    </div>
  );
}

export default function BusinessClientsPage() {
  const { data, loading, error, changeStatus } = useVenueData();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [openAppt, setOpenAppt] = useState<string | null>(null);
  const today = todayISO();
  const clients = useMemo(() => (data ? deriveClients(data.appts, data.profiles, today) : []), [data, today]);
  const shown = searchClients(clients, q);
  const selId = params.get('c');
  const sel = selId ? clients.find((c) => c.id === selId) : undefined;
  const appt = openAppt ? data?.appts.find((a) => a.id === openAppt) : undefined;

  const select = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('c', id);
    else p.delete('c');
    setParams(p);
    window.scrollTo(0, 0);
  };

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <div className="banner-amber">{error}</div>
      ) : sel ? (
        <ClientDetail c={sel} onBack={() => select(null)} onOpen={setOpenAppt} />
      ) : (
        <>
          <div className="between" style={{ marginBottom: 14 }}>
            <h2 className="h-card">
              Clients <span className="muted" style={{ fontSize: 16, fontWeight: 600 }}>{clients.length}</span>
            </h2>
            <input
              className="input h44"
              type="search"
              placeholder="Search name, email or phone"
              aria-label="Search clients"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              style={{ maxWidth: 320, flex: '1 1 220px' }}
            />
          </div>
          {clients.length === 0 ? (
            <div className="empty">
              <div className="empty-title">No clients yet</div>
              <p>Everyone who books with you will be listed here with their visit history.</p>
            </div>
          ) : (
            <div className="card" style={{ overflow: 'hidden' }}>
              <div className="client-row head">
                <span>Client</span>
                <span className="r">Visits</span>
                <span className="r hide-n">Last visit</span>
                <span className="r hide-n">Spent</span>
                <span className="r hide-n">No-shows</span>
              </div>
              {shown.map((c) => (
                <button key={c.id} className="client-row" onClick={() => select(c.id)}>
                  <span style={{ minWidth: 0 }}>
                    <span className="nm" style={{ display: 'block' }}>{c.name}</span>
                    <span className="muted" style={{ fontSize: 13 }}>{c.email || c.phone || (c.upcoming ? `${c.upcoming} upcoming` : '')}</span>
                  </span>
                  <span className="r">
                    <strong>{c.visits}</strong>
                    {c.upcoming > 0 && <span className="muted"> +{c.upcoming}</span>}
                  </span>
                  <span className="r hide-n">{short(c.lastVisit)}</span>
                  <span className="r hide-n">{money(c.spent)}</span>
                  <span className="r hide-n" style={{ color: c.noShows ? 'var(--danger)' : undefined }}>{c.noShows}</span>
                </button>
              ))}
              {shown.length === 0 && <div className="muted" style={{ padding: 16 }}>No clients match “{q}”.</div>}
            </div>
          )}
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            Built from your bookings. Visits and spend count bookings up to today that weren’t cancelled or no-shows.
          </p>
        </>
      )}
      {appt && (
        <BizBookingDrawer appt={appt} customer={data?.profiles.get(appt.userId)} onClose={() => setOpenAppt(null)} onStatus={changeStatus} />
      )}
    </div>
  );
}
