#!/usr/bin/env node
// Sends one generic push through the Expo push service. No access token and no credentials are used.
// Usage: node scripts/send-push.mjs "ExponentPushToken[xxxx]" ["ExponentPushToken[yyyy]" ...]
// The text is deliberately generic (design spec 8.6: push content is generic only).

const ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const RECEIPTS = 'https://exp.host/--/api/v2/push/getReceipts';
const TOKEN_RE = /^Expo(nent)?PushToken\[[^\]]+\]$/;

const tokens = process.argv.slice(2);
if (tokens.length === 0 || tokens.some((t) => !TOKEN_RE.test(t))) {
  console.error('Usage: node scripts/send-push.mjs "ExponentPushToken[...]" [more tokens]');
  process.exit(2);
}

const messages = tokens.map((to) => ({
  to,
  title: 'Buridan',
  body: 'Your move in Buridan',
  sound: 'default',
  channelId: 'default',
  // High priority asks FCM and APNs to deliver at once instead of batching, which matters for a one-off test
  // push to a phone that is idle or in Doze.
  priority: 'high',
}));

async function post(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

const sent = await post(ENDPOINT, messages);
const tickets = Array.isArray(sent.data) ? sent.data : [sent.data];
let failed = false;
tickets.forEach((t, i) => {
  if (t?.status === 'ok') console.log(`ticket ok for token ${i + 1}: ${t.id}`);
  else {
    failed = true;
    console.error(`ticket error for token ${i + 1}: ${JSON.stringify(t)}`);
  }
});

const ids = tickets.filter((t) => t?.status === 'ok').map((t) => t.id);
if (ids.length > 0) {
  // Receipts appear after Expo has handed the message to FCM or APNs. Wait a little, then look once.
  await new Promise((r) => setTimeout(r, 15000));
  const receipts = await post(RECEIPTS, { ids });
  for (const [id, r] of Object.entries(receipts.data ?? {})) {
    if (r.status === 'ok') console.log(`receipt ${id}: delivered to the push provider`);
    else {
      failed = true;
      console.error(`receipt ${id}: ${r.message ?? 'error'} ${JSON.stringify(r.details ?? {})}`);
    }
  }
  if (Object.keys(receipts.data ?? {}).length === 0) console.log('No receipt yet. Check again in a few minutes.');
}
process.exit(failed ? 1 : 0);
