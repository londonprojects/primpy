import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { importOutreachPreviews, type OutreachImportRow } from '../services/outreach';
import { LoginGate, Spinner } from '../components/ui';
import { auth } from '../firebase';
import { download } from '../utils/files';

/**
 * `/admin/outreach` — Primpy admins (Firebase Auth custom claim `admin: true`) upload a CSV of salons
 * (salon name, website, area, email) and get one private, unpublished preview per salon, each with
 * its own claim link. "Check" is a dry run; "Create previews" writes. Salons already listed are
 * skipped and re-running the same file creates nothing. The links are only in the downloaded CSV.
 * Same as scripts/outreach-previews.mjs.
 */
export default function AdminOutreachPage() {
  const { user } = useAuth();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [prefill, setPrefill] = useState(true);
  const [busy, setBusy] = useState<'' | 'check' | 'apply'>('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ apply: boolean; rows: OutreachImportRow[]; csv: string; counts: Record<string, number> } | null>(null);

  useEffect(() => {
    let live = true;
    setIsAdmin(null);
    const u = auth.currentUser;
    if (!user || !u) return;
    u.getIdTokenResult()
      .then((t) => live && setIsAdmin(t.claims.admin === true))
      .catch(() => live && setIsAdmin(false));
    return () => {
      live = false;
    };
  }, [user]);

  if (!user) return <div className="wrap page"><LoginGate title="Admin" text="Log in with a Primpy admin account." /></div>;
  if (isAdmin === null) return <div className="wrap page"><Spinner /></div>;
  if (!isAdmin) {
    return (
      <div className="wrap page">
        <div className="empty"><div className="empty-title">Admins only</div><p>This page is for the Primpy team.</p></div>
      </div>
    );
  }

  const onFile = async (f: File | undefined) => {
    setResult(null);
    setError('');
    if (!f) return;
    if (f.size > 500_000) return setError('That file is too large (500 KB max).');
    setFileName(f.name);
    setCsv(await f.text());
  };

  const run = async (apply: boolean) => {
    if (apply && !window.confirm('Create a preview for every new salon in this file?')) return;
    setBusy(apply ? 'apply' : 'check');
    setError('');
    try {
      const r = await importOutreachPreviews(csv, apply, prefill);
      setResult({ apply: r.apply, rows: r.results, csv: r.csv, counts: r.counts });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed.');
    } finally {
      setBusy('');
    }
  };

  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

  return (
    <div className="wrap w880 page">
      <div className="between" style={{ marginBottom: 18 }}>
        <h1 className="h-page" style={{ margin: 0 }}>Outreach previews</h1>
        <Link to="/admin/claims" className="btn btn-outline btn-sm h40">Claim requests</Link>
      </div>
      <div className="card card-pad-lg">
        <p style={{ marginTop: 0 }}>
          Upload a CSV with <code>salon name, website, area, email</code>. Each new salon gets a private preview (not live, not indexed) and a
          claim link that expires in 30 days. Only the person signed in with that email can claim it, with no approval needed.
          Salons already on Primpy are skipped; uploading the same file again creates nothing.
        </p>
        <label className="field">
          CSV file
          <input className="input h48" type="file" accept=".csv,text/csv" onChange={(e) => void onFile(e.target.files?.[0])} />
        </label>
        {fileName && <p className="muted" style={{ fontSize: 14 }}>{fileName}: {Math.max(0, csv.split(/\r?\n/).filter((l) => l.trim()).length - 1)} row(s)</p>}
        <label className="row" style={{ gap: 8, fontSize: 14, margin: '8px 0 14px' }}>
          <input type="checkbox" checked={prefill} onChange={(e) => setPrefill(e.target.checked)} />
          Fill in name, address, hours, treatments and prices from each salon’s own website (only what it states)
        </label>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn btn-outline btn-sm h44" disabled={!csv || !!busy} onClick={() => void run(false)}>
            {busy === 'check' ? 'Checking…' : 'Check (dry run)'}
          </button>
          <button className="btn btn-teal btn-sm h44 btn-bold" disabled={!csv || !!busy} onClick={() => void run(true)}>
            {busy === 'apply' ? 'Creating…' : 'Create previews'}
          </button>
        </div>
        {busy && prefill && <p className="muted" style={{ fontSize: 13 }}>Reading websites can take a few minutes for a long list.</p>}
        {error && <div className="err">{error}</div>}
      </div>

      {result && (
        <div className="card card-pad-lg" style={{ marginTop: 16 }}>
          <div className="between" style={{ marginBottom: 12 }}>
            <h2 className="h-card" style={{ margin: 0 }}>{result.apply ? 'Created' : 'Dry run: nothing written'}</h2>
            <button
              className="btn btn-ink btn-sm h40"
              onClick={() => download(`outreach-previews-${stamp}.csv`, result.csv, 'text/csv;charset=utf-8')}
            >
              Download CSV
            </button>
          </div>
          <p className="muted" style={{ fontSize: 14, marginTop: 0 }}>
            {Object.entries(result.counts).map(([k, n]) => `${n} ${k}`).join(' · ')}
            {result.apply ? ' — the links are only in this download: keep it private.' : ''}
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 14 }}>
              <thead>
                <tr style={{ textAlign: 'left' }}>
                  <th style={{ padding: 6 }}>Salon</th>
                  <th style={{ padding: 6 }}>Email</th>
                  <th style={{ padding: 6 }}>Status</th>
                  <th style={{ padding: 6 }}>Link</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r, i) => (
                  <tr key={i} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: 6 }}>{r.name}</td>
                    <td style={{ padding: 6 }}>{r.email}</td>
                    <td style={{ padding: 6 }}>{r.status}</td>
                    <td style={{ padding: 6 }}>{r.preview_link ? <a href={r.preview_link} target="_blank" rel="noreferrer">open</a> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
