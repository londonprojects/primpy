# Listing claims: auto-approval by email domain

`functions/claimAutoApprove.js` (rules, tested in `functions/test/claimAutoApprove.test.js`), wired in `functions/index.js`.

When a `venue_claim_requests` doc is created, `primpy_onClaimRequestCreated` approves it at once only if:

1. the claimant was signed in, Firebase Auth says their email is **verified**, and it is the email on the request;
2. the email's domain is exactly the venue's website domain (`websiteDomain`, `www.` ignored; subdomains don't count);
3. neither domain is a free mail provider (gmail, outlook, hotmail, yahoo, icloud, btinternet…) or a booking /
   site-builder platform (treatwell, fresha, booksy, wix, squarespace…);
4. the listing is still an unclaimed imported listing and no unexpired claim link is already out.

Everything else stays `pending` in `/admin/claims`, with the reason shown (`autoApproval.reason`).

Approval is the same as an admin's: a hashed one-time token on the listing, a 14-day link emailed straight away
(`sendClaimLink`), `reviewedBy: auto-email-domain`, `autoApproved: true`, `autoApprovedAt`.

**Daily digest** (`primpy_autoClaimDigest`, 08:13 Europe/London): emails the last 24 hours of auto-approvals to
`PRIMPY_CLAIM_DIGEST_TO` (comma-separated, in `functions/.env`). Each row has a Revoke link to
`primpy_revokeAutoClaim`, signed with `PRIMPY_CLAIM_REVOKE_SECRET` and valid 7 days. Opening the link shows one Revoke
button; only pressing it revokes (mail scanners open links, so a GET never changes anything). Admins can also revoke
from `/admin/claims` (`primpy_revokeVenueClaim`).

**Revoking**: link not used yet → the link stops working and the listing is claimable again. Already claimed → the
imported listing goes back to an unclaimed live listing, the claimant's copy is set to `role: customer`,
`listingStatus: unlisted`, and bookings that followed the claim move back.

Before deploying:

```
firebase functions:secrets:set PRIMPY_CLAIM_REVOKE_SECRET --project currentlyremote-snip
```

and add `PRIMPY_CLAIM_DIGEST_TO=you@example.com` to `functions/.env`.
