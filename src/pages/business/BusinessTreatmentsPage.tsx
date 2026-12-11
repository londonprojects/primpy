import { useEffect, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import BusinessNav from '../../components/BusinessNav';
import { Spinner } from '../../components/ui';
import { categories } from '../../config/categories';
import {
  emptyTreatment,
  fetchVenueProfile,
  saveTreatments,
  type SpotSyncResult,
  type TreatmentDraft,
} from '../../services/business';

/** One line under a treatment saying whether it's on Spot Slots. */
function SpotStatus({ row, result }: { row: TreatmentDraft; result?: SpotSyncResult }) {
  if (result && !result.ok) {
    const draft = Boolean(result.spotExperienceId);
    return (
      <div className={`spot-status ${draft ? 'draft' : 'off'}`}>
        {draft ? 'On Spot Slots as a draft, not bookable yet: ' : 'Not on Spot Slots: '}
        {result.error || result.code || 'sync failed'}
      </div>
    );
  }
  if (result?.ok) {
    return result.bookingEnabled === false ? (
      <div className="spot-status draft">On Spot Slots, booking switched off</div>
    ) : (
      <div className="spot-status on">On Spot Slots</div>
    );
  }
  if (row.spotExperienceId && row.spotBookingEnabled === false) {
    return <div className="spot-status draft">On Spot Slots as a draft, not bookable yet. Save to try again.</div>;
  }
  return row.spotExperienceId ? (
    <div className="spot-status on">On Spot Slots</div>
  ) : (
    <div className="spot-status none">Not on Spot Slots yet. Save to sync it.</div>
  );
}

export default function BusinessTreatmentsPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<TreatmentDraft[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [sync, setSync] = useState<Record<string, SpotSyncResult>>({});

  useEffect(() => {
    if (!user) return;
    fetchVenueProfile(user.id)
      .then(({ treatments }) => setRows(treatments))
      .catch((e) => setMsg(e?.message ?? 'Could not load treatments'))
      .finally(() => setLoading(false));
  }, [user]);

  const update = (id: string, patch: Partial<TreatmentDraft>) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    setMsg('');
  };
  const remove = (id: string) => { setRows((rs) => rs.filter((r) => r.id !== id)); setMsg(''); };
  const add = () => setRows((rs) => [...rs, emptyTreatment()]);

  const save = async () => {
    if (!user) return;
    setBusy(true);
    setMsg('');
    try {
      const outcome = await saveTreatments(user.id, rows);
      const byId: Record<string, SpotSyncResult> = {};
      for (const r of outcome.results ?? []) byId[r.serviceId] = r;
      setSync(byId);
      // Reload so rows pick up the Spot Slots ids the sync just stored.
      const { treatments } = await fetchVenueProfile(user.id);
      setRows(treatments);
      if (outcome.error) {
        setMsg(`Saved, but couldn't sync to Spot Slots: ${outcome.error}`);
      } else {
        const results = outcome.results ?? [];
        const live = results.filter((r) => r.ok && r.bookingEnabled !== false).length;
        setMsg(
          results.length === 0 || live === results.length
            ? 'Saved'
            : `Saved. ${live} of ${results.length} treatments are bookable on Spot Slots.`,
        );
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wrap w880 page">
      <BusinessNav />
      <div className="card card-pad-lg">
        <div className="between" style={{ marginBottom: 14 }}>
          <h2 className="h-card" style={{ margin: 0 }}>Treatments</h2>
          <button className="btn btn-outline btn-sm h44" style={{ fontSize: 14 }} onClick={add}>
            + Add treatment
          </button>
        </div>

        {loading ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <p className="muted">No treatments yet. Add your first one so customers can book it.</p>
        ) : (
          rows.map((r) => (
            <div key={r.id} className="biz-treatment">
              <label className="field" style={{ flex: '2 1 180px' }}>
                Name
                <input className="input h48" value={r.name} onChange={(e) => update(r.id, { name: e.target.value })} />
              </label>
              <label className="field" style={{ flex: '1 1 130px' }}>
                Category
                <select className="input h48" value={r.category} onChange={(e) => update(r.id, { category: e.target.value })}>
                  <option value="">—</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
              <label className="field" style={{ width: 80 }}>
                Mins
                <input className="input h48" type="number" min={0} value={r.duration} onChange={(e) => update(r.id, { duration: Number(e.target.value) })} />
              </label>
              <label className="field" style={{ width: 80 }}>
                £
                <input className="input h48" type="number" min={0} value={r.price} onChange={(e) => update(r.id, { price: Number(e.target.value) })} />
              </label>
              <button className="icon-btn" title="Remove" onClick={() => remove(r.id)}>✕</button>
              {r.name.trim() && <SpotStatus row={r} result={sync[r.id]} />}
            </div>
          ))
        )}

        {!loading && (
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn btn-teal btn-sm h48 btn-bold" style={{ fontSize: 15, padding: '0 22px' }} disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Save treatments'}
            </button>
            <span className="ok-msg">{msg}</span>
          </div>
        )}
      </div>
    </div>
  );
}
