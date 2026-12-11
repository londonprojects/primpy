import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { fetchVenueBookings, setAppointmentStatus } from '../services/appointments';
import { fetchCustomerProfiles, fetchVenueSchedule } from '../services/business';
import type { CustomerProfile, OpeningHours, TimeOff } from '../services/businessStats';
import type { Appointment } from '../types';

/**
 * The signed-in venue's bookings (+ customer names and its hours / time off), shared by the
 * Calendar, Clients and Insights pages. Kept in memory for a minute so switching tabs is instant.
 */
interface VenueData {
  appts: Appointment[];
  profiles: Map<string, CustomerProfile>;
  openingHours: OpeningHours;
  timeOff: TimeOff[];
}

let cache: { uid: string; at: number; data: VenueData } | null = null;
const TTL = 60_000;

function errorText(e: unknown): string {
  const err = e as { code?: string; message?: string };
  return err?.code === 'permission-denied'
    ? 'Cannot read bookings — the backend rules may not grant venues read access.'
    : err?.message ?? 'Could not load bookings';
}

export function useVenueData() {
  const { user } = useAuth();
  const uid = user?.id ?? '';
  const fresh = cache && cache.uid === uid && Date.now() - cache.at < TTL ? cache.data : null;
  const [data, setData] = useState<VenueData | null>(fresh);
  const [loading, setLoading] = useState(!fresh);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!uid) return;
    setLoading(true);
    setError('');
    try {
      const [appts, schedule] = await Promise.all([fetchVenueBookings(uid), fetchVenueSchedule(uid).catch(() => ({ openingHours: {}, timeOff: [] }))]);
      const profiles = await fetchCustomerProfiles(appts.map((a) => a.userId)).catch(() => new Map<string, CustomerProfile>());
      const next = { appts, profiles, ...schedule };
      cache = { uid, at: Date.now(), data: next };
      setData(next);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [uid]);

  useEffect(() => {
    if (!fresh) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  /** Change a booking's status (complete / no-show / cancel) and update every page's copy. */
  const changeStatus = useCallback(
    async (id: string, status: Appointment['status']) => {
      await setAppointmentStatus(id, status);
      setData((prev) => {
        if (!prev) return prev;
        const next = { ...prev, appts: prev.appts.map((a) => (a.id === id ? { ...a, status } : a)) };
        if (cache?.uid === uid) cache = { ...cache, data: next };
        return next;
      });
    },
    [uid],
  );

  return { uid, data, loading, error, reload: load, changeStatus };
}

/** Drop the cached copy (after editing hours / time off). */
export function invalidateVenueData() {
  cache = null;
}
