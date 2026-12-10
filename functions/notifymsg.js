// POST /notifymsg  { id }   header: x-push-key = env.NOTIFY_KEY
// Called by a Supabase database trigger for EVERY new row in messages, so every message
// (admin -> customer, deal buyer <-> seller, deal chat, system events) produces a notification.
// Customers get an app push (FCM) + web push. Admins get web push (admin phones only).
// Env: SUPABASE_URL, SUPABASE_SERVICE_KEY, NOTIFY_KEY, FCM_SERVICE_ACCOUNT, VAPID_PUBLIC, VAPID_PRIVATE_JWK
import { sendFcm } from './_fcm.js';
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = new TextEncoder();
async function vapidAuth(env, endpoint) {
  const aud = new URL(endpoint).origin;
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const p = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 43200, sub: 'mailto:efootballetstore@gmail.com' })));
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(h + '.' + p));
  return `vapid t=${h}.${p}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
}
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

function describe(m, c) {
  const x = (m.meta && typeof m.meta === 'object') ? m.meta : {};
  const k = String(m.kind || '');
  if (x.bx === 'ask_code' || k === 'code_req') return ['\u{1F510} ኮድ ሙላ', 'Enter your code now'];
  if (k === 'cred_req' || x.bx === 'ask_login') return ['\u{1F511} መግቢያ ሙላ', 'Send your account login now'];
  if (x.dc) return ['\u{1F4AC} ስለ ስምምነትዎ አዲስ መልዕክት', 'New message about your deal'];
  if (x.receipt) return ['\u{1F9FE} ደረሰኝ ደርሷል', 'A receipt was sent'];
  if (x.bx || x.pw_deal || x.payout_deal) return ['\u{1F4AC} አዲስ መልዕክት', 'New message'];
  if (k === 'image') return ['\u{1F4F7} ፎቶ ደርሷል', 'New photo'];
  if (k === 'voice' || k === 'audio') return ['\u{1F3A4} የድምፅ መልዕክት', 'New voice message'];
  if (c && c.kind === 'support' && m.role === 'admin' && m.body) return ['\u{1F4AC} eFootballET', cut(m.body, 90)];
  return ['\u{1F4AC} አዲስ መልዕክት', 'New message from eFootballET'];
}

export async function onRequestPost({ request, env }) {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
  try {
    if (!env.NOTIFY_KEY || request.headers.get('x-push-key') !== env.NOTIFY_KEY) return json({ error: 'forbidden' }, 403);
    const SB = env.SUPABASE_URL, K = env.SUPABASE_SERVICE_KEY;
    const H = { apikey: K, Authorization: 'Bearer ' + K };
    const { id } = await request.json();
    const ms = await (await fetch(`${SB}/rest/v1/messages?id=eq.${Number(id)}&select=id,conv_id,sender_id,role,kind,body,meta`, { headers: H })).json();
    const m = ms && ms[0];
    if (!m) return json({ skipped: 'no-msg' });
    // dedupe (the app may also call /notifypush for the same message)
    const d = await fetch(`${SB}/rest/v1/admin_notified`, { method: 'POST', headers: { ...H, 'content-type': 'application/json', Prefer: 'return=representation,resolution=ignore-duplicates' }, body: JSON.stringify({ k: 'pm:' + m.id }) });
    const ins = await d.json();
    if (!(Array.isArray(ins) && ins.length)) return json({ skipped: 'dup' });

    const cs = await (await fetch(`${SB}/rest/v1/conversations?id=eq.${m.conv_id}&select=kind,buyer_id,seller_id`, { headers: H })).json();
    const c = cs && cs[0];
    if (!c) return json({ skipped: 'no-conv' });
    const adminRows = await (await fetch(`${SB}/rest/v1/admins?select=user_id`, { headers: H })).json();
    const adminIds = (Array.isArray(adminRows) ? adminRows : []).map((a) => a.user_id);

    let to = [];
    if (c.kind === 'support') {
      to = m.role === 'admin' || adminIds.includes(m.sender_id) ? [c.buyer_id] : adminIds;
    } else {
      to = [m.sender_id === c.buyer_id ? c.seller_id : c.buyer_id].filter(Boolean);
      if (m.kind === 'deal_agree' || m.kind === 'exchange_accept') to = to.concat(adminIds);
    }
    to = [...new Set(to.filter((x) => x && x !== m.sender_id))];
    if (!to.length) return json({ skipped: 'no-recipient' });
    const [title, text] = describe(m, c);
    const toAdmins = to.filter((u) => adminIds.includes(u));
    const toUsers = to.filter((u) => !adminIds.includes(u));

    // 1) app push for customers
    let fcm = 0;
    if (toUsers.length && env.FCM_SERVICE_ACCOUNT) {
      const tk = await (await fetch(`${SB}/rest/v1/fcm_tokens?user_id=in.(${toUsers.join(',')})&select=token`, { headers: H })).json();
      const r = await sendFcm(env, (Array.isArray(tk) ? tk : []).map((t) => t.token), 'eFootballET', title + (text ? ' · ' + text : ''), 'ef-' + m.conv_id);
      fcm = r.sent;
      for (const t of r.dead) await fetch(`${SB}/rest/v1/fcm_tokens?token=eq.${encodeURIComponent(t)}`, { method: 'DELETE', headers: H });
    }
    // 2) web push
    let sent = 0;
    if (env.VAPID_PUBLIC && env.VAPID_PRIVATE_JWK) {
      const subsAll = await (await fetch(`${SB}/rest/v1/push_subs?user_id=in.(${to.join(',')})&select=id,user_id,endpoint,app`, { headers: H })).json();
      const byUser = {};
      for (const s of Array.isArray(subsAll) ? subsAll : []) (byUser[s.user_id] = byUser[s.user_id] || []).push(s);
      let subs = [];
      for (const u of Object.keys(byUser)) {
        const adm = byUser[u].filter((s) => s.app === 'admin');
        subs = subs.concat(toAdmins.includes(u) && adm.length ? adm : byUser[u].filter((s) => s.app !== 'admin'));
      }
      for (const s of subs) {
        try {
          const r = await fetch(s.endpoint, { method: 'POST', headers: { TTL: '86400', Urgency: 'high', Authorization: await vapidAuth(env, s.endpoint), 'Content-Length': '0' } });
          if (r.status === 404 || r.status === 410) await fetch(`${SB}/rest/v1/push_subs?id=eq.${s.id}`, { method: 'DELETE', headers: H });
          else if (r.ok) sent++;
        } catch (e) {}
      }
    }
    return json({ fcm, web: sent });
  } catch (e) {
    return json({ error: 'server' }, 500);
  }
}
