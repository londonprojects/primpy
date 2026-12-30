import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { listClaimRequests, reviewClaim, revokeClaim, type ClaimRequest } from '../services/supply';
import { ErrorCard, LoginGate, Spinner } from '../components/ui';
import { auth } from '../firebase';

/**
 * `/admin/claims` — Primpy admins (Firebase Auth custom claim `admin: true`, set with the Admin SDK;
 * NOT users/{uid}.role, which is a venue role and owner-writable) review "claim your listing" requests.
 * Approve = check the claimant first (e.g. call the venue's listed number), then issue a claim link
 * (emailed to the claimant and shown here to copy). Venue suggestions are read in the Firebase
 * console (`venue_suggestions`); the rules allow no client reads of them.
 */
export default function AdminClaimsPage() {
  const { user } = useAuth();
  const [rows, setRows] = useState<ClaimRequest[] | null>(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [links, setLinks] = useState<Record<string, { url: string; emailed: boolean }>>({});
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);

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

  const load = useCallback(() => {
    setError('');
    setRows(null);
    listClaimRequests()
      .then(setRows)
      .catch((e) => setError(e instanceof Error ? e.message : 'Could not load requests.'));
  }, []);

  useEffect(() => {
    if (isAdmin) load();
  }, [isAdmin, load]);

  if (!user) return <div className="wrap page"><LoginGate title="Admin" text="Log in with a Primpy admin account." /></div>;
  if (isAdmin === null) return <div className="wrap page"><Spinner /></div>;
  if (!isAdmin) {
    return (
      <div className="wrap page">
        <div className="empty"><div className="empty-title">Admins only</div><p>This page is for the Primpy team.</p></div>
      </div>
    );
  }

  const act = async (r: ClaimRequest, decision: 'approve' | 'reject') => {
    if (decision === 'reject' && !window.confirm(`Reject ${r.claimantName}’s request for ${r.venueName}?`)) return;
    setBusyId(r.id);
    setRowError((m) => ({ ...m, [r.id]: '' }));
    try {
      const res = await reviewClaim(r.id, decision);
      if (res.claimUrl) setLinks((m) => ({ ...m, [r.id]: { url: res.claimUrl!, emailed: !!res.emailed } }));
      setRows(
        (list) =>
          list?.map((x) =>
            x.id === r.id
              ? {
                  ...x,
                  status: res.status,
                  supportRef: res.supportRef ?? x.supportRef,
                  emailStatus: res.emailStatus ?? x.emailStatus,
                  linkExpiresAt: res.expiresAt ?? x.linkExpiresAt,
                }
              : x,
          ) ?? null,
      );
    } catch (e) {
      setRowError((m) => ({ ...m, [r.id]: e instanceof Error ? e.message : 'Failed.' }));
    } finally {
      setBusyId('');
    }
  };

  const revoke = async (r: ClaimRequest) => {
    if (!window.confirm(`Revoke ${r.claimantName}’s claim on ${r.venueName}? Their link stops working${r.status === 'claimed' ? ', their copy of the venue comes down' : ''} and the listing can be claimed again.`)) return;
    setBusyId(r.id);
    setRowError((m) => ({ ...m, [r.id]: '' }));
    try {
      await revokeClaim(r.id);
      setRows((list) => list?.map((x) => (x.id === r.id ? { ...x, status: 'revoked' } : x)) ?? null);
    } catch (e) {
      setRowError((m) => ({ ...m, [r.id]: e instanceof Error ? e.message : 'Failed.' }));
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="wrap w880 page">
      <div className="between" style={{ marginBottom: 18 }}>
        <h1 className="h-page" style={{ margin: 0 }}>Claim requests</h1>
        <div className="row" style={{ gap: 8 }}>
          <Link to="/admin/outreach" className="btn btn-outline btn-sm h40">Outreach previews</Link>
          <button className="btn btn-outline btn-sm h40" onClick={load}>Refresh</button>
        </div>
      </div>
      {error ? (
        <ErrorCard title="Couldn’t load claim requests" text={error} onRetry={load} />
      ) : !rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <div className="empty"><div className="empty-title">No requests yet</div><p>Requests from “Is this your business?” appear here.</p></div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {rows.map((r) => (
            <div key={r.id} className="card card-pad">
              <div className="between" style={{ alignItems: 'flex-start', gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <Link to={`/venue/${r.venueId}`} style={{ fontWeight: 800, fontSize: 17 }}>{r.venueName}</Link>
                  <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>
                    {r.claimantName} ({r.role}) · <a href={`mailto:${r.claimantEmail}`}>{r.claimantEmail}</a>
                    {r.claimantPhone ? ` · ${r.claimantPhone}` : ''}
                    {r.createdAt ? ` · ${new Date(r.createdAt).toLocaleString('en-GB')}` : ''}
                  </div>
                  {(r.supportRef || r.emailStatus) && (
                    <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                      {r.supportRef ? <>Ref: <code>{r.supportRef}</code></> : null}
                      {r.supportRef && r.emailStatus ? ' · ' : null}
                      {r.emailStatus ? <>Email: <strong>{r.emailStatus}</strong>{r.emailErrorCode ? ` (${r.emailErrorCode})` : ''}</> : null}
                    </div>
                  )}
                  {r.message && <p style={{ margin: '8px 0 0', fontSize: 14 }}>“{r.message}”</p>}
                </div>
                <span className={`status-pill claim-status-${r.status}`}>{r.autoApproved ? `${r.status} · auto` : r.status}</span>
              </div>
              {r.status === 'pending' && r.autoReason && (
                <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>Not auto-approved: {r.autoReason.replace(/_/g, ' ')}</div>
              )}
              {(r.status === 'pending' || r.status === 'approved') && (
                <div className="row" style={{ gap: 8, marginTop: 12 }}>
                  <button className="btn btn-teal btn-sm h40" disabled={busyId === r.id} onClick={() => act(r, 'approve')}>
                    {r.status === 'approved' ? 'Send a new link' : 'Approve & send link'}
                  </button>
                  <button className="btn btn-outline btn-sm h40" disabled={busyId === r.id} onClick={() => act(r, 'reject')}>Reject</button>
                  {r.status === 'approved' && (
                    <button className="btn btn-outline btn-sm h40" disabled={busyId === r.id} onClick={() => revoke(r)}>Revoke</button>
                  )}
                </div>
              )}
              {r.status === 'claimed' && (
                <div className="row" style={{ gap: 8, marginTop: 12 }}>
                  <button className="btn btn-outline btn-sm h40" disabled={busyId === r.id} onClick={() => revoke(r)}>Revoke claim</button>
                </div>
              )}
              {links[r.id] && (
                <div className="banner-teal" style={{ marginTop: 12, wordBreak: 'break-all' }}>
                  {links[r.id].emailed ? 'Emailed to the claimant. ' : 'Email not sent — send this link yourself: '}
                  <code>{links[r.id].url}</code>
                </div>
              )}
              {rowError[r.id] && <div className="err">{rowError[r.id]}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
