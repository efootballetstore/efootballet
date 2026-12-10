// Shared helper: send an app push (Firebase Cloud Messaging HTTP v1) from a Cloudflare function.
// Needs env FCM_SERVICE_ACCOUNT = the whole service-account JSON (Firebase > Project settings > Service accounts).
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = new TextEncoder();
let cache = { tok: '', exp: 0 };

async function accessToken(sa) {
  if (cache.tok && Date.now() < cache.exp) return cache.tok;
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const p = b64u(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(h + '.' + p));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + h + '.' + p + '.' + b64u(sig) });
  const j = await r.json();
  if (!j.access_token) throw new Error('fcm-token');
  cache = { tok: j.access_token, exp: Date.now() + 3300 * 1000 };
  return cache.tok;
}

// returns { sent, dead:[tokens to delete] }
export async function sendFcm(env, tokens, title, body, tag) {
  const out = { sent: 0, dead: [] };
  if (!env.FCM_SERVICE_ACCOUNT || !tokens.length) return out;
  const sa = JSON.parse(env.FCM_SERVICE_ACCOUNT);
  const at = await accessToken(sa);
  for (const t of tokens) {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + at },
      body: JSON.stringify({ message: { token: t, notification: { title, body },
        android: { priority: 'HIGH', ttl: '86400s', notification: { channel_id: 'ef_alerts', tag: tag || 'ef', sound: 'default', default_vibrate_timings: true } },
        data: { open: 'messages' } } }),
    });
    if (r.ok) out.sent++;
    else if (r.status === 404 || r.status === 400) out.dead.push(t);
  }
  return out;
}
