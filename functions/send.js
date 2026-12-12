/** Resend sender, same pattern as SpareKitchen's notify.js (plain fetch, Idempotency-Key). */
export async function sendEmail({
  apiKey,
  from,
  idempotencyKey,
  to,
  replyTo,
  subject,
  html,
  text,
  tags,
  fetchImpl = fetch,
  url = 'https://api.resend.com/emails',
}) {
  if (!apiKey || apiKey === 'none') {
    console.log('[email skipped: no PRIMPY_RESEND_API_KEY]')
    return { skipped: true }
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      html,
      text,
      ...(replyTo ? { reply_to: replyTo } : {}),
      ...(Array.isArray(tags) && tags.length ? { tags } : {}),
    }),
  })
  if (!res.ok) throw new Error(`Resend HTTP ${res.status}`)
  return res.json()
}
