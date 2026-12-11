/**
 * Pure helpers for the venue tools (calendar, clients, insights). Everything is derived in the
 * browser from the venue's own `appointments` (barberId == venue uid) — no extra collections.
 *
 * Scale: the business pages load ALL of a venue's appointments in one query. That's fine for a
 * few thousand bookings; beyond that, page by date range (needs a barberId+date index) and move
 * client / insight totals to a scheduled function.
 */
import type { Appointment } from '../types';
import { addDaysISO, parseISODate, timeToMin, toISODate } from '../utils/format';

/* ---------- Status ---------- */

/** Snip writes 'confirmed' / 'noshow' too; fold them into the four Primpy shows. */
export type BizStatus = 'scheduled' | 'completed' | 'cancelled' | 'no-show';

export function bizStatus(a: Pick<Appointment, 'status'>): BizStatus {
  const s = String(a.status);
  if (s === 'completed') return 'completed';
  if (s === 'cancelled') return 'cancelled';
  if (s === 'no-show' || s === 'noshow') return 'no-show';
  return 'scheduled'; // scheduled, confirmed, rescheduled
}

export const STATUS_LABEL: Record<BizStatus, string> = {
  scheduled: 'Booked',
  completed: 'Completed',
  cancelled: 'Cancelled',
  'no-show': 'No-show',
};

/** A booking that still happened / will happen (not cancelled, not a no-show). */
export const counts = (a: Appointment) => {
  const s = bizStatus(a);
  return s === 'scheduled' || s === 'completed';
};

export const DEFAULT_MINUTES = 30;
export const durationOf = (a: Appointment) => (a.duration && a.duration > 0 ? a.duration : DEFAULT_MINUTES);
export const treatmentsOf = (a: Appointment) =>
  a.serviceName
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** What's been paid and what's left to take at the venue. */
export function paymentText(a: Appointment): string {
  const paid = a.amountPaid || 0;
  const due = Math.max(0, a.price - paid);
  const m = (n: number) => `£${Number.isInteger(n) ? n : n.toFixed(2)}`;
  if (a.paymentMethod === 'full') return paid > 0 ? `Paid in full online (${m(paid)})` : 'Card payment pending';
  if (a.paymentMethod === 'deposit') return paid > 0 ? `Deposit ${m(paid)} paid · ${m(due)} at venue` : 'Deposit pending';
  return a.price > 0 ? `Pay at venue · ${m(a.price)}` : 'Pay at venue';
}

/* ---------- Opening hours (same shape as functions/venueListingApi.js + availability.js) ---------- */

export const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
export type DayKey = (typeof DAY_KEYS)[number];
/** 'HH:MM-HH:MM' or 'closed'. */
export type OpeningHours = Partial<Record<DayKey, string>>;

export interface TimeOff {
  /** London local 'YYYY-MM-DDTHH:MM'. */
  start: string;
  end: string;
  reason?: string;
}

/** Primpy's fixed hours until a venue sets its own (src/config/slots.ts). */
export const DEFAULT_HOURS: Record<DayKey, string> = {
  monday: '09:00-19:00',
  tuesday: '09:00-19:00',
  wednesday: '09:00-19:00',
  thursday: '09:00-19:00',
  friday: '09:00-19:00',
  saturday: '09:00-19:00',
  sunday: 'closed',
};

export function parseDayHours(v: string | undefined): { open: number; close: number } | 'closed' | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.toLowerCase() === 'closed') return 'closed';
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const open = +m[1] * 60 + +m[2];
  const close = +m[3] * 60 + +m[4];
  return open < close && close <= 1440 ? { open, close } : null;
}

/** Monday-first day key for a YYYY-MM-DD. */
export function dayKeyOf(date: string): DayKey {
  const d = parseISODate(date) ?? new Date();
  return DAY_KEYS[(d.getDay() + 6) % 7];
}

/** Minutes of `date` covered by a time-off block, or null. */
export function timeOffOnDay(t: TimeOff, date: string): { start: number; end: number } | null {
  const at = (stamp: string) => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(stamp);
    if (!m) return null;
    if (m[1] < date) return 0;
    if (m[1] > date) return 1440;
    return Math.min(1440, +m[2] * 60 + +m[3]);
  };
  const s = at(t.start);
  const e = at(t.end);
  return s === null || e === null || s >= e ? null : { start: s, end: e };
}

/* ---------- Calendar ---------- */

/** Monday of the week containing `date`. */
export function weekStart(date: string): string {
  const d = parseISODate(date) ?? new Date();
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return toISODate(d);
}

export function weekDates(date: string): string[] {
  const start = weekStart(date);
  return Array.from({ length: 7 }, (_, i) => addDaysISO(start, i));
}

/** First and last minute to draw for these days: opening hours, widened to fit every booking. */
export function gridBounds(hours: OpeningHours, dates: string[], appts: Appointment[]): { from: number; to: number } {
  let from = Infinity;
  let to = -Infinity;
  for (const date of dates) {
    const h = parseDayHours(hours[dayKeyOf(date)] ?? DEFAULT_HOURS[dayKeyOf(date)]);
    if (h && h !== 'closed') {
      from = Math.min(from, h.open);
      to = Math.max(to, h.close);
    }
  }
  for (const a of appts) {
    if (!dates.includes(a.date) || !/^\d{2}:\d{2}$/.test(a.time)) continue;
    const s = timeToMin(a.time);
    from = Math.min(from, s);
    to = Math.max(to, s + durationOf(a));
  }
  if (!Number.isFinite(from)) return { from: 9 * 60, to: 19 * 60 };
  return { from: Math.floor(from / 60) * 60, to: Math.min(1440, Math.ceil(to / 60) * 60) };
}

export interface PlacedBooking {
  appt: Appointment;
  start: number;
  end: number;
  /** Column within overlapping bookings, and how many columns that cluster has. */
  lane: number;
  lanes: number;
}

/** Lay out one day's bookings side by side where they overlap. */
export function layoutDay(appts: Appointment[]): PlacedBooking[] {
  const items = appts
    .filter((a) => /^\d{2}:\d{2}$/.test(a.time))
    .map((a) => ({ appt: a, start: timeToMin(a.time), end: timeToMin(a.time) + durationOf(a), lane: 0, lanes: 1 }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let cluster: PlacedBooking[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const n = Math.max(1, ...cluster.map((c) => c.lane + 1));
    for (const c of cluster) c.lanes = n;
    cluster = [];
  };
  for (const it of items) {
    if (it.start >= clusterEnd) {
      flush();
      clusterEnd = -1;
    }
    const used = new Set(cluster.filter((c) => c.end > it.start).map((c) => c.lane));
    let lane = 0;
    while (used.has(lane)) lane++;
    it.lane = lane;
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.end);
  }
  flush();
  return items;
}

/* ---------- Clients ---------- */

export interface CustomerProfile {
  name: string;
  email?: string;
  phone?: string;
}

export interface Client {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  /** Bookings that took place (date ≤ today, not cancelled / no-show). */
  visits: number;
  upcoming: number;
  noShows: number;
  cancelled: number;
  lastVisit: string | null;
  nextVisit: string | null;
  /** Value of visits that took place (booking price). */
  spent: number;
  bookings: Appointment[];
}

export function deriveClients(
  appts: Appointment[],
  profiles: Map<string, CustomerProfile>,
  today: string,
): Client[] {
  const by = new Map<string, Appointment[]>();
  for (const a of appts) {
    const id = a.userId || 'unknown';
    if (!by.has(id)) by.set(id, []);
    by.get(id)!.push(a);
  }
  const out: Client[] = [];
  for (const [id, list] of by) {
    const sorted = [...list].sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
    const past = sorted.filter((a) => counts(a) && a.date <= today);
    const future = sorted.filter((a) => counts(a) && a.date > today && bizStatus(a) === 'scheduled');
    const p = profiles.get(id);
    out.push({
      id,
      name: p?.name || (id === 'unknown' ? 'Unknown customer' : 'Customer'),
      email: p?.email,
      phone: p?.phone,
      visits: past.length,
      upcoming: future.length,
      noShows: sorted.filter((a) => bizStatus(a) === 'no-show').length,
      cancelled: sorted.filter((a) => bizStatus(a) === 'cancelled').length,
      lastVisit: past[0]?.date ?? null,
      nextVisit: future.length ? future[future.length - 1].date : null,
      spent: past.reduce((s, a) => s + (a.price || 0), 0),
      bookings: sorted,
    });
  }
  return out.sort((a, b) => (b.lastVisit ?? b.nextVisit ?? '').localeCompare(a.lastVisit ?? a.nextVisit ?? '') || a.name.localeCompare(b.name));
}

export function searchClients(list: Client[], q: string): Client[] {
  const s = q.trim().toLowerCase();
  if (!s) return list;
  return list.filter((c) => [c.name, c.email, c.phone].some((v) => v && v.toLowerCase().includes(s)));
}

/* ---------- Insights ---------- */

export interface MonthStats {
  bookings: number;
  revenue: number;
  paidOnline: number;
  avgTicket: number;
  noShows: number;
  cancelled: number;
}

export function monthKey(date: string): string {
  return date.slice(0, 7);
}

export function prevMonthKey(key: string): string {
  const [y, m] = key.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function monthStats(appts: Appointment[], key: string): MonthStats {
  const inMonth = appts.filter((a) => monthKey(a.date) === key);
  const live = inMonth.filter(counts);
  const revenue = live.reduce((s, a) => s + (a.price || 0), 0);
  return {
    bookings: live.length,
    revenue,
    paidOnline: live.reduce((s, a) => s + (a.amountPaid || 0), 0),
    avgTicket: live.length ? revenue / live.length : 0,
    noShows: inMonth.filter((a) => bizStatus(a) === 'no-show').length,
    cancelled: inMonth.filter((a) => bizStatus(a) === 'cancelled').length,
  };
}

/** % change, or null when there's nothing to compare against. */
export function change(now: number, before: number): number | null {
  if (!before) return null;
  return Math.round(((now - before) / before) * 100);
}

/** Share of clients (with at least one visit) who came back at least twice. */
export function rebookRate(clients: Client[]): { rate: number; returning: number; total: number } {
  const seen = clients.filter((c) => c.visits + c.upcoming >= 1 && c.id !== 'unknown');
  const returning = seen.filter((c) => c.visits + c.upcoming >= 2).length;
  return { rate: seen.length ? Math.round((returning / seen.length) * 100) : 0, returning, total: seen.length };
}

export function topTreatments(appts: Appointment[], n = 5): { name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const a of appts.filter(counts)) for (const t of treatmentsOf(a)) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, n);
}

export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Bookings per weekday, Monday first. */
export function byWeekday(appts: Appointment[]): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (const a of appts.filter(counts)) {
    const d = parseISODate(a.date);
    if (d) out[(d.getDay() + 6) % 7]++;
  }
  return out;
}

/** Bookings by start hour, for the hours that have any (plus 9–18 so the axis is stable). */
export function byHour(appts: Appointment[]): { hour: number; count: number }[] {
  const m = new Map<number, number>();
  for (let h = 9; h < 19; h++) m.set(h, 0);
  for (const a of appts.filter(counts)) {
    if (!/^\d{2}:\d{2}$/.test(a.time)) continue;
    const h = Math.floor(timeToMin(a.time) / 60);
    m.set(h, (m.get(h) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => a[0] - b[0]).map(([hour, count]) => ({ hour, count }));
}
