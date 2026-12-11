import { CLOSING_TIME } from '../config/slots';
import type { Venue } from '../types';
import { parseISODate } from './format';

export const WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const LABEL: Record<(typeof WEEK)[number], string> = {
  monday: 'Monday', tuesday: 'Tuesday', wednesday: 'Wednesday', thursday: 'Thursday',
  friday: 'Friday', saturday: 'Saturday', sunday: 'Sunday',
};

export interface DayHours {
  day: (typeof WEEK)[number];
  label: string;
  closed: boolean;
  open: string;
  close: string;
}

const RANGE = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/;

/** A venue's hours for one weekday: its own `openingHours` if set, else the site default (Mon–Sat 9:00–close). */
export function dayHours(venue: Pick<Venue, 'openingHours'>, day: (typeof WEEK)[number]): DayHours {
  const raw = venue.openingHours?.[day];
  if (raw !== undefined) {
    const m = RANGE.exec(raw.trim());
    if (m) return { day, label: LABEL[day], closed: false, open: m[1], close: m[2] };
    return { day, label: LABEL[day], closed: true, open: '', close: '' };
  }
  const closed = day === 'sunday';
  return { day, label: LABEL[day], closed, open: closed ? '' : '9:00', close: closed ? '' : CLOSING_TIME };
}

export function hoursOn(venue: Pick<Venue, 'openingHours'>, dateISO: string): DayHours {
  const d = parseISODate(dateISO);
  const idx = d ? (d.getDay() + 6) % 7 : 0; // JS Sunday=0 → our Monday-first index
  return dayHours(venue, WEEK[idx]);
}

export function weekHours(venue: Pick<Venue, 'openingHours'>): DayHours[] {
  return WEEK.map((d) => dayHours(venue, d));
}
