import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import BusinessNav from '../../components/BusinessNav';
import { Spinner } from '../../components/ui';
import { fetchVenueSchedule, saveOpeningHours, saveTimeOff } from '../../services/business';
import { DAY_KEYS, DEFAULT_HOURS, parseDayHours, type DayKey, type OpeningHours, type TimeOff } from '../../services/businessStats';
import { invalidateVenueData } from '../../hooks/useVenueData';
import { addDaysISO, todayISO } from '../../utils/format';

interface DayRow {
  open: boolean;
  from: string;
  to: string;
}

const label = (k: DayKey) => k[0].toUpperCase() + k.slice(1);

function toRows(h: OpeningHours): Record<DayKey, DayRow> {
  const out = {} as Record<DayKey, DayRow>;
  for (const k of DAY_KEYS) {
    const v = h[k] ?? DEFAULT_HOURS[k];
    const p = parseDayHours(v);
    out[k] = p && p !== 'closed' ? { open: true, from: v.slice(0, 5), to: v.slice(6) } : { open: false, from: '09:00', to: '19:00' };
  }
  return out;
}

function fromRows(rows: Record<DayKey, DayRow>): { hours: OpeningHours; bad: DayKey | null } {
  const hours: OpeningHours = {};
  for (const k of DAY_KEYS) {
    const r = rows[k];
    if (!r.open) hours[k] = 'closed';
    else {
      if (!(r.from < r.to)) return { hours, bad: k };
      hours[k] = `${r.from}-${r.to}`;
    }
  }
  return { hours, bad: null };
}

/** "Wed 24 Dec 00:00 → Sat 27 Dec 00:00" in friendlier words. */
function offText(t: TimeOff): string {
  const fmt = (s: string) => {
    const d = new Date(`${s}:00`);
    return isNaN(d.getTime()) ? s : d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  };
  if (t.start.endsWith('T00:00') && t.end.endsWith('T00:00')) {
    const day = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    const first = t.start.slice(0, 10);
    const last = addDaysISO(t.end.slice(0, 10), -1);
    return first === last ? `${day(first)} · all day` : `${day(first)} – ${day(last)} · all day`;
  }
  return `${fmt(t.start)} → ${fmt(t.end)}`;
}

export default function BusinessHoursPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<Record<DayKey, DayRow>>(toRows({}));
  const [usingDefault, setUsingDefault] = useState(false);
  const [offs, setOffs] = useState<TimeOff[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ date: todayISO(), endDate: todayISO(), allDay: true, from: '12:00', to: '13:00', reason: '' });
  const [offMsg, setOffMsg] = useState('');

  useEffect(() => {
    if (!user) return;
    fetchVenueSchedule(user.id)
      .then(({ openingHours, timeOff }) => {
        setRows(toRows(openingHours));
        setUsingDefault(Object.keys(openingHours).length === 0);
        setOffs(timeOff);
      })
      .catch((e) => setMsg(e?.message ?? 'Could not load your hours'))
      .finally(() => setLoading(false));
  }, [user]);

  const setDay = (k: DayKey, patch: Partial<DayRow>) => {
    setRows((r) => ({ ...r, [k]: { ...r[k], ...patch } }));
    setMsg('');
  };

  const saveHours = async () => {
    if (!user) return;
    const { hours, bad } = fromRows(rows);
    if (bad) return setMsg(`${label(bad)}: closing time must be after opening time.`);
    setBusy(true);
    try {
      await saveOpeningHours(user.id, hours);
      invalidateVenueData();
      setUsingDefault(false);
      setMsg('Saved');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const persistOffs = async (next: TimeOff[], done: string) => {
    if (!user) return;
    setBusy(true);
    try {
      await saveTimeOff(user.id, next);
      invalidateVenueData();
      setOffs(next.slice().sort((a, b) => a.start.localeCompare(b.start)));
      setOffMsg(done);
    } catch (e) {
      setOffMsg(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  const addOff = () => {
    const endDate = draft.endDate < draft.date ? draft.date : draft.endDate;
    const t: TimeOff = draft.allDay
      ? { start: `${draft.date}T00:00`, end: `${addDaysISO(endDate, 1)}T00:00`, reason: draft.reason.trim() }
      : { start: `${draft.date}T${draft.from}`, end: `${draft.date}T${draft.to}`, reason: draft.reason.trim() };
    if (!(t.start < t.end)) return setOffMsg('The end must be after the start.');
    setDraft((d) => ({ ...d, reason: '' }));
    void persistOffs([...offs, t], 'Time off added');
  };

  const today = todayISO();
  const upcoming = offs.filter((t) => t.end.slice(0, 10) >= today);
  const past = offs.length - upcoming.length;

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      {loading ? (
        <Spinner />
      ) : (
        <>
          <div className="card card-pad-lg" style={{ marginBottom: 16 }}>
            <h2 className="h-card" style={{ marginBottom: 6 }}>Opening hours</h2>
            <p className="muted" style={{ fontSize: 14, margin: '0 0 12px' }}>
              {usingDefault ? 'You haven’t set hours yet, so Primpy uses Mon–Sat 9:00–19:00. ' : ''}
              Customers can’t book outside these hours. For now Primpy only offers times Mon–Sat between 9:00 and 19:00, so
              longer hours or Sunday opening don’t add extra times yet.
            </p>
            {DAY_KEYS.map((k) => (
              <div key={k} className="hours-row">
                <strong>{label(k)}</strong>
                <label className="row" style={{ gap: 8, fontSize: 14 }}>
                  <input type="checkbox" checked={rows[k].open} onChange={(e) => setDay(k, { open: e.target.checked })} /> Open
                </label>
                <div className="times">
                  {rows[k].open ? (
                    <>
                      <input className="input h44" type="time" step={900} aria-label={`${label(k)} opens`} value={rows[k].from} onChange={(e) => setDay(k, { from: e.target.value })} />
                      <span className="muted">to</span>
                      <input className="input h44" type="time" step={900} aria-label={`${label(k)} closes`} value={rows[k].to} onChange={(e) => setDay(k, { to: e.target.value })} />
                    </>
                  ) : (
                    <span className="muted">Closed</span>
                  )}
                </div>
              </div>
            ))}
            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn btn-teal btn-sm h48 btn-bold" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy} onClick={saveHours}>
                {busy ? 'Saving…' : 'Save hours'}
              </button>
              <span className="ok-msg">{msg}</span>
            </div>
          </div>

          <div className="card card-pad-lg">
            <h2 className="h-card" style={{ marginBottom: 6 }}>Time off</h2>
            <p className="muted" style={{ fontSize: 14, margin: '0 0 12px' }}>
              Block holidays, training or a long lunch. Those times disappear from your booking page; existing bookings stay put.
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,180px),1fr))', gap: 12, alignItems: 'end' }}>
              <label className="field">
                {draft.allDay ? 'From' : 'Date'}
                <input className="input h44" type="date" value={draft.date} min={today} onChange={(e) => setDraft((d) => ({ ...d, date: e.target.value }))} />
              </label>
              {draft.allDay ? (
                <label className="field">
                  Until (inclusive)
                  <input className="input h44" type="date" value={draft.endDate} min={draft.date} onChange={(e) => setDraft((d) => ({ ...d, endDate: e.target.value }))} />
                </label>
              ) : (
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  <label className="field" style={{ flex: 1 }}>
                    From
                    <input className="input h44" type="time" step={900} value={draft.from} onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))} />
                  </label>
                  <label className="field" style={{ flex: 1 }}>
                    To
                    <input className="input h44" type="time" step={900} value={draft.to} onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))} />
                  </label>
                </div>
              )}
              <label className="field">
                Reason (optional)
                <input className="input h44" maxLength={60} placeholder="Holiday" value={draft.reason} onChange={(e) => setDraft((d) => ({ ...d, reason: e.target.value }))} />
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <label className="row" style={{ gap: 8, fontSize: 14 }}>
                <input type="checkbox" checked={draft.allDay} onChange={(e) => setDraft((d) => ({ ...d, allDay: e.target.checked }))} /> All day
              </label>
              <button className="btn btn-ink btn-sm h44" style={{ fontSize: 14 }} disabled={busy} onClick={addOff}>
                Add time off
              </button>
              <span className="ok-msg">{offMsg}</span>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>Reasons are shown on your calendar and can be seen by signed-in users of the app, so keep them short.</p>

            <div style={{ marginTop: 14 }}>
              {upcoming.length === 0 ? (
                <div className="muted" style={{ fontSize: 14 }}>No time off booked.</div>
              ) : (
                upcoming.map((t) => (
                  <div key={`${t.start}-${t.end}`} className="off-row">
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700 }}>{t.reason || 'Time off'}</div>
                      <div className="muted" style={{ fontSize: 14 }}>{offText(t)}</div>
                    </div>
                    <button
                      className="icon-btn"
                      aria-label="Remove time off"
                      disabled={busy}
                      onClick={() => void persistOffs(offs.filter((x) => x !== t), 'Removed')}
                    >
                      ✕
                    </button>
                  </div>
                ))
              )}
              {past > 0 && (
                <button className="btn-text" style={{ fontSize: 13, marginTop: 10 }} disabled={busy} onClick={() => void persistOffs(upcoming, 'Cleared past time off')}>
                  Clear {past} past block{past === 1 ? '' : 's'}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
