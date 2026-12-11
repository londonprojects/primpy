import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import BusinessNav from '../../components/BusinessNav';
import BizBookingDrawer from '../../components/BizBookingDrawer';
import { Segmented, Spinner } from '../../components/ui';
import { useNarrow } from '../../hooks/useMedia';
import { useVenueData } from '../../hooks/useVenueData';
import {
  bizStatus,
  counts,
  dayKeyOf,
  DEFAULT_HOURS,
  gridBounds,
  layoutDay,
  parseDayHours,
  STATUS_LABEL,
  timeOffOnDay,
  treatmentsOf,
  weekDates,
  type BizStatus,
  type CustomerProfile,
  type OpeningHours,
  type TimeOff,
} from '../../services/businessStats';
import type { Appointment } from '../../types';
import { addDaysISO, dayParts, money, parseISODate, todayISO } from '../../utils/format';

const PPM = 1.1; // pixels per minute
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function rangeLabel(dates: string[]): string {
  const a = parseISODate(dates[0]);
  const b = parseISODate(dates[dates.length - 1]);
  if (!a || !b) return '';
  if (dates.length === 1) return a.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const sameMonth = a.getMonth() === b.getMonth();
  const left = a.toLocaleDateString('en-GB', sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' });
  return `${left} – ${b.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** Shaded closed hours and time-off blocks for one day, in grid minutes. */
function blockedFor(date: string, hours: OpeningHours, timeOff: TimeOff[], from: number, to: number) {
  const out: { start: number; end: number; label?: string; kind: 'closed' | 'off' }[] = [];
  const h = parseDayHours(hours[dayKeyOf(date)] ?? DEFAULT_HOURS[dayKeyOf(date)]);
  if (h === 'closed') out.push({ start: from, end: to, kind: 'closed', label: 'Closed' });
  else if (h) {
    if (h.open > from) out.push({ start: from, end: h.open, kind: 'closed' });
    if (h.close < to) out.push({ start: h.close, end: to, kind: 'closed' });
  }
  for (const t of timeOff) {
    const r = timeOffOnDay(t, date);
    if (r && r.end > from && r.start < to) out.push({ start: Math.max(r.start, from), end: Math.min(r.end, to), kind: 'off', label: t.reason || 'Time off' });
  }
  return out;
}

function DayColumn({
  date,
  appts,
  hours,
  timeOff,
  from,
  to,
  profiles,
  onOpen,
  compact,
}: {
  date: string;
  appts: Appointment[];
  hours: OpeningHours;
  timeOff: TimeOff[];
  from: number;
  to: number;
  profiles: Map<string, CustomerProfile>;
  onOpen: (a: Appointment) => void;
  compact: boolean;
}) {
  const placed = layoutDay(appts);
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  return (
    <div className="cal-col" style={{ height: (to - from) * PPM }}>
      {blockedFor(date, hours, timeOff, from, to).map((b, i) => (
        <div key={i} className={b.kind === 'off' ? 'cal-off' : 'cal-closed'} style={{ top: (b.start - from) * PPM, height: (b.end - b.start) * PPM }}>
          {b.kind === 'off' || b.label ? b.label : null}
        </div>
      ))}
      {date === todayISO() && nowMin >= from && nowMin <= to && <div className="cal-now" style={{ top: (nowMin - from) * PPM }} />}
      {placed.map((p) => {
        const s = bizStatus(p.appt);
        const h = Math.max(22, (p.end - p.start) * PPM - 2);
        const name = profiles.get(p.appt.userId)?.name ?? 'Customer';
        return (
          <button
            key={p.appt.id}
            className={`cal-b s-${s}`}
            style={{
              top: (p.start - from) * PPM + 1,
              height: h,
              left: `calc(${(p.lane / p.lanes) * 100}% + 2px)`,
              width: `calc(${100 / p.lanes}% - 4px)`,
            }}
            title={`${p.appt.time} ${name} — ${p.appt.serviceName} (${STATUS_LABEL[s]})`}
            onClick={() => onOpen(p.appt)}
          >
            <div className="n">
              {!compact && <span className="t">{p.appt.time} </span>}
              {name}
            </div>
            {h > 34 && <div className="s">{compact ? p.appt.time : treatmentsOf(p.appt).join(', ')}</div>}
          </button>
        );
      })}
    </div>
  );
}

function Agenda({
  dates,
  byDate,
  timeOff,
  hours,
  profiles,
  onOpen,
}: {
  dates: string[];
  byDate: Map<string, Appointment[]>;
  timeOff: TimeOff[];
  hours: OpeningHours;
  profiles: Map<string, CustomerProfile>;
  onOpen: (a: Appointment) => void;
}) {
  return (
    <div>
      {dates.map((date) => {
        const list = (byDate.get(date) ?? []).slice().sort((a, b) => a.time.localeCompare(b.time));
        const p = dayParts(date);
        const offs = timeOff.map((t) => ({ t, r: timeOffOnDay(t, date) })).filter((x) => x.r);
        const closed = parseDayHours(hours[dayKeyOf(date)] ?? DEFAULT_HOURS[dayKeyOf(date)]) === 'closed';
        return (
          <section key={date} className="agenda-day">
            <h3 className={date === todayISO() ? 'today' : ''}>
              {date === todayISO() ? 'Today · ' : ''}
              {p.long}
            </h3>
            {offs.map(({ t, r }, i) => (
              <div key={i} className="agenda-off">
                {t.reason || 'Time off'} · {r!.start === 0 && r!.end === 1440 ? 'all day' : `${hhmm(r!.start)}–${hhmm(r!.end)}`}
              </div>
            ))}
            {list.length === 0 && offs.length === 0 && <div className="muted" style={{ fontSize: 14 }}>{closed ? 'Closed' : 'No bookings'}</div>}
            {list.map((a) => {
              const s = bizStatus(a);
              return (
                <button key={a.id} className={`agenda-row s-${s}`} onClick={() => onOpen(a)}>
                  <span className="tm">{a.time || '—'}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontWeight: 700 }}>{profiles.get(a.userId)?.name ?? 'Customer'}</span>
                    <span className="muted" style={{ display: 'block', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {a.serviceName}
                    </span>
                  </span>
                  <span className={`pill pill-${s}`}>{STATUS_LABEL[s]}</span>
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

export default function BusinessCalendarPage() {
  const narrow = useNarrow();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { data, loading, error, changeStatus, reload } = useVenueData();
  const [openId, setOpenId] = useState<string | null>(null);

  const d = params.get('d');
  const date = d && DATE_RE.test(d) ? d : todayISO();
  const view: 'day' | 'week' = params.get('v') === 'day' ? 'day' : 'week';
  const dates = useMemo(() => (view === 'day' && !narrow ? [date] : weekDates(date)), [view, date, narrow]);

  const set = (next: { d?: string; v?: string }) => {
    const p = new URLSearchParams(params);
    if (next.d) p.set('d', next.d);
    if (next.v) p.set('v', next.v);
    setParams(p, { replace: true });
  };
  const step = (dir: 1 | -1) => set({ d: addDaysISO(date, dir * (dates.length === 1 ? 1 : 7)) });

  useEffect(() => {
    if (openId && data && !data.appts.some((a) => a.id === openId)) setOpenId(null);
  }, [data, openId]);

  const appts = data?.appts ?? [];
  const byDate = useMemo(() => {
    const m = new Map<string, Appointment[]>();
    for (const a of appts) {
      if (!dates.includes(a.date)) continue;
      if (!m.has(a.date)) m.set(a.date, []);
      m.get(a.date)!.push(a);
    }
    return m;
  }, [appts, dates]);
  const inRange = [...byDate.values()].flat();
  const live = inRange.filter(counts);
  const hours = data?.openingHours ?? {};
  const timeOff = data?.timeOff ?? [];
  const profiles = data?.profiles ?? new Map<string, CustomerProfile>();
  const { from, to } = gridBounds(hours, dates, inRange);
  const open = openId ? appts.find((a) => a.id === openId) : undefined;

  const legend: BizStatus[] = ['scheduled', 'completed', 'no-show', 'cancelled'];

  return (
    <div className="wrap w1100 page">
      <BusinessNav />

      <div className="cal-toolbar">
        <button className="cal-arrow" aria-label="Previous" onClick={() => step(-1)}>
          ‹
        </button>
        <button className="btn btn-outline btn-sm h44" style={{ fontSize: 14 }} onClick={() => set({ d: todayISO() })}>
          Today
        </button>
        <button className="cal-arrow" aria-label="Next" onClick={() => step(1)}>
          ›
        </button>
        <div className="cal-title">{rangeLabel(dates)}</div>
        {!narrow && (
          <Segmented
            small
            options={[
              ['day', 'Day'],
              ['week', 'Week'],
            ]}
            value={view}
            onChange={(v) => set({ v })}
          />
        )}
        <button className="btn btn-outline btn-sm h44" style={{ fontSize: 14 }} onClick={() => navigate('/business/hours')}>
          Hours & time off
        </button>
      </div>

      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <div className="banner-amber">
          {error}{' '}
          <button className="btn-text" onClick={() => void reload()}>
            Try again
          </button>
        </div>
      ) : (
        <>
          <p className="cal-sum">
            {live.length} booking{live.length === 1 ? '' : 's'} · {money(live.reduce((s, a) => s + a.price, 0))} booked
            {inRange.length > live.length ? ` · ${inRange.length - live.length} cancelled / no-show` : ''}
          </p>
          {narrow ? (
            <>
              <div className="cal-strip" role="tablist" aria-label="Day">
                {dates.map((dt) => {
                  const p = dayParts(dt);
                  const n = (byDate.get(dt) ?? []).filter(counts).length;
                  return (
                    <button key={dt} role="tab" aria-selected={dt === date} className={`day-tile${dt === date ? ' on' : ''}`} onClick={() => set({ d: dt })}>
                      <span className="dow">{p.dow}</span>
                      <span className="num">{p.dnum}</span>
                      <span className="cnt">{n ? `${n}` : '·'}</span>
                    </button>
                  );
                })}
              </div>
              <Agenda dates={[date]} byDate={byDate} timeOff={timeOff} hours={hours} profiles={profiles} onOpen={(a) => setOpenId(a.id)} />
            </>
          ) : (
            <>
              <div className="cal" style={{ gridTemplateColumns: `56px repeat(${dates.length}, 1fr)`, ['--hour' as string]: `${60 * PPM}px` }}>
                <div className="cal-head" />
                {dates.map((dt) => {
                  const p = dayParts(dt);
                  return (
                    <button
                      key={dt}
                      className={`cal-head${dt === todayISO() ? ' today' : ''}`}
                      style={{ border: 0, borderBottom: '1px solid var(--line)', cursor: dates.length > 1 ? 'pointer' : 'default' }}
                      onClick={() => dates.length > 1 && set({ d: dt, v: 'day' })}
                      title={dates.length > 1 ? 'Open day view' : undefined}
                    >
                      {p.dow}
                      <b>{p.dnum}</b>
                    </button>
                  );
                })}
                <div className="cal-times" style={{ height: (to - from) * PPM }}>
                  {Array.from({ length: (to - from) / 60 + 1 }, (_, i) => from + i * 60)
                    .filter((m, i) => i > 0 && m < to)
                    .map((m) => (
                      <span key={m} style={{ top: (m - from) * PPM }}>
                        {hhmm(m)}
                      </span>
                    ))}
                </div>
                {dates.map((dt) => (
                  <DayColumn
                    key={dt}
                    date={dt}
                    appts={byDate.get(dt) ?? []}
                    hours={hours}
                    timeOff={timeOff}
                    from={from}
                    to={to}
                    profiles={profiles}
                    onOpen={(a) => setOpenId(a.id)}
                    compact={dates.length > 1}
                  />
                ))}
              </div>
              <div className="cal-legend">
                {legend.map((s) => (
                  <span key={s}>
                    <i className={`cal-b s-${s}`} style={{ position: 'static', padding: 0, borderLeftWidth: 0 }} />
                    {STATUS_LABEL[s]}
                  </span>
                ))}
                <span>
                  <i className="cal-off" style={{ position: 'static', padding: 0 }} />
                  Time off
                </span>
              </div>
            </>
          )}
        </>
      )}

      {open && (
        <BizBookingDrawer
          appt={open}
          customer={profiles.get(open.userId)}
          onClose={() => setOpenId(null)}
          onStatus={changeStatus}
          onOpenClient={(id) => navigate(`/business/clients?c=${encodeURIComponent(id)}`)}
        />
      )}
    </div>
  );
}
