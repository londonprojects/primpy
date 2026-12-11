import { useMemo } from 'react';
import BusinessNav from '../../components/BusinessNav';
import { Spinner } from '../../components/ui';
import { useVenueData } from '../../hooks/useVenueData';
import {
  byHour,
  byWeekday,
  change,
  deriveClients,
  monthKey,
  monthStats,
  prevMonthKey,
  rebookRate,
  topTreatments,
  WEEKDAY_SHORT,
} from '../../services/businessStats';
import { money, parseISODate, todayISO } from '../../utils/format';

function Delta({ now, before, invert }: { now: number; before: number; invert?: boolean }) {
  const c = change(now, before);
  if (c === null) return <div className="d">{now ? 'nothing last month' : '—'}</div>;
  const good = invert ? c < 0 : c > 0;
  return (
    <div className={`d ${c === 0 ? '' : good ? 'up' : 'down'}`}>
      {c > 0 ? '▲' : c < 0 ? '▼' : '='} {Math.abs(c)}% vs last month
    </div>
  );
}

function Columns({ data, label }: { data: { k: string; v: number }[]; label: string }) {
  const max = Math.max(1, ...data.map((d) => d.v));
  return (
    <div className="cols" role="img" aria-label={`${label}: ${data.map((d) => `${d.k} ${d.v}`).join(', ')}`}>
      {data.map((d) => (
        <div key={d.k} className="c" title={`${d.k}: ${d.v}`}>
          <span style={{ color: 'var(--ink)', fontWeight: 700 }}>{d.v || ''}</span>
          <i className={d.v === max && d.v > 0 ? 'peak' : ''} style={{ height: `${(d.v / max) * 100}%` }} />
          <span>{d.k}</span>
        </div>
      ))}
    </div>
  );
}

export default function BusinessInsightsPage() {
  const { data, loading, error } = useVenueData();
  const today = todayISO();
  const cur = monthKey(today);
  const prev = prevMonthKey(cur);
  const s = useMemo(() => {
    if (!data) return null;
    const appts = data.appts;
    const clients = deriveClients(appts, data.profiles, today);
    const since = new Date();
    since.setDate(since.getDate() - 90);
    const recent = appts.filter((a) => (parseISODate(a.date)?.getTime() ?? 0) >= since.getTime());
    return {
      now: monthStats(appts, cur),
      before: monthStats(appts, prev),
      rebook: rebookRate(clients),
      top: topTreatments(appts, 6),
      days: byWeekday(recent),
      hours: byHour(recent),
      total: appts.length,
    };
  }, [data, cur, prev, today]);

  const monthName = (k: string) => new Date(`${k}-01T12:00:00`).toLocaleDateString('en-GB', { month: 'long' });

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <div className="banner-amber">{error}</div>
      ) : !s || s.total === 0 ? (
        <div className="empty">
          <div className="empty-title">No insights yet</div>
          <p>Once customers start booking you’ll see revenue, regulars and your busiest times here.</p>
        </div>
      ) : (
        <>
          <h2 className="h-card" style={{ marginBottom: 4 }}>{monthName(cur)} so far</h2>
          <p className="muted" style={{ fontSize: 14, margin: '0 0 14px' }}>Compared with all of {monthName(prev)}. Revenue is the booked value of bookings that weren’t cancelled or no-shows.</p>
          <div className="stat-grid">
            <div className="stat">
              <div className="k">Bookings</div>
              <div className="v">{s.now.bookings}</div>
              <Delta now={s.now.bookings} before={s.before.bookings} />
            </div>
            <div className="stat">
              <div className="k">Revenue</div>
              <div className="v">{money(s.now.revenue)}</div>
              <Delta now={s.now.revenue} before={s.before.revenue} />
            </div>
            <div className="stat">
              <div className="k">Average ticket</div>
              <div className="v">{money(Math.round(s.now.avgTicket))}</div>
              <Delta now={s.now.avgTicket} before={s.before.avgTicket} />
            </div>
            <div className="stat">
              <div className="k">Rebook rate</div>
              <div className="v">{s.rebook.rate}%</div>
              <div className="d">
                {s.rebook.returning} of {s.rebook.total} clients came back
              </div>
            </div>
          </div>
          <div className="stat-grid">
            <div className="stat">
              <div className="k">Paid online</div>
              <div className="v" style={{ fontSize: 22 }}>{money(s.now.paidOnline)}</div>
              <div className="d">deposits and card payments</div>
            </div>
            <div className="stat">
              <div className="k">No-shows</div>
              <div className="v" style={{ fontSize: 22 }}>{s.now.noShows}</div>
              <Delta now={s.now.noShows} before={s.before.noShows} invert />
            </div>
            <div className="stat">
              <div className="k">Cancellations</div>
              <div className="v" style={{ fontSize: 22 }}>{s.now.cancelled}</div>
              <Delta now={s.now.cancelled} before={s.before.cancelled} invert />
            </div>
          </div>

          <div className="ins-grid">
            <div className="card card-pad">
              <h3 style={{ fontSize: 16, fontWeight: 800, margin: '0 0 14px' }}>Top treatments</h3>
              <div className="bars">
                {s.top.map((t) => (
                  <div key={t.name} className="bar-row">
                    <span className="lbl" title={t.name}>{t.name}</span>
                    <span className="bar-track">
                      <span className="bar-fill" style={{ display: 'block', width: `${(t.count / s.top[0].count) * 100}%` }} />
                    </span>
                    <span className="num">{t.count}</span>
                  </div>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 12, margin: '12px 0 0' }}>All time, by number of bookings.</p>
            </div>
            <div className="card card-pad">
              <h3 style={{ fontSize: 16, fontWeight: 800, margin: '0 0 6px' }}>Busiest days</h3>
              <Columns label="Bookings by weekday" data={s.days.map((v, i) => ({ k: WEEKDAY_SHORT[i], v }))} />
              <p className="muted" style={{ fontSize: 12, margin: '12px 0 0' }}>Last 90 days.</p>
            </div>
            <div className="card card-pad" style={{ gridColumn: '1 / -1' }}>
              <h3 style={{ fontSize: 16, fontWeight: 800, margin: '0 0 6px' }}>Busiest hours</h3>
              <Columns label="Bookings by start hour" data={s.hours.map((h) => ({ k: `${h.hour}`, v: h.count }))} />
              <p className="muted" style={{ fontSize: 12, margin: '12px 0 0' }}>Bookings by start time, last 90 days.</p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
