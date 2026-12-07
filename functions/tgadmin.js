// POST /tgadmin  { type, ref, what }   (Authorization: Bearer <customer access token>)
// Sends a short Telegram message to the admin chat the moment a customer sends something important
// (a code, a login, a receipt, a deal step). Needs BOT_TOKEN and ADMIN_CHAT (already used by the bot).
const OK_REF = /^[A-Za-z0-9#_-]{1,24}$/;
const ORDER_TYPES = ['order', 'receipt', 'ready', 'login', 'code'];
const DEAL_TYPES = ['deal', 'exp', 'ev', 'bx', 'payout'];

export async function onRequestPost({ request, env }) {
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
  try {
    const SB = env.SUPABASE_URL, K = env.SUPABASE_SERVICE_KEY;
    if (!env.BOT_TOKEN || !env.ADMIN_CHAT) return json({ skipped: 'config' });
    const H = { apikey: K, Authorization: 'Bearer ' + K, 'content-type': 'application/json' };
    const u = await fetch(`${SB}/auth/v1/user`, { headers: { apikey: K, Authorization: request.headers.get('authorization') || '' } });
    if (!u.ok) return json({ error: 'auth' }, 401);
    const uid = (await u.json()).id;
    const { type, ref, what } = await request.json();
    const r = String(ref || '');
    const w = String(what || '').slice(0, 20).replace(/[^A-Za-z0-9_]/g, '');
    if (!OK_REF.test(r) || ![...ORDER_TYPES, ...DEAL_TYPES].includes(type)) return json({ error: 'bad' }, 400);

    if (ORDER_TYPES.includes(type)) {
      const os = await (await fetch(`${SB}/rest/v1/orders?code=eq.${encodeURIComponent(r)}&user_id=eq.${uid}&select=code`, { headers: H })).json();
      if (!Array.isArray(os) || !os[0]) return json({ error: 'order' }, 403);
    }
    // at most 8 alerts per user per minute
    const bucket = Math.floor(Date.now() / 60000);
    let slot = -1;
    for (let i = 0; i < 8; i++) {
      const d = await fetch(`${SB}/rest/v1/admin_notified`, { method: 'POST', headers: { ...H, Prefer: 'return=representation,resolution=ignore-duplicates' }, body: JSON.stringify({ k: `tg:${uid}:${bucket}:${i}` }) });
      const ins = await d.json();
      if (Array.isArray(ins) && ins.length) { slot = i; break; }
    }
    if (slot < 0) return json({ skipped: 'rate' });

    const D = 'Deal D' + r;
    const text = {
      order: '🛒 New order · ' + r,
      receipt: '🧾 Receipt sent · ' + r,
      ready: '🙋 Customer is READY · ' + r,
      login: '👤 Login sent · ' + r,
      code: '🔐 CODE received · ' + r,
      deal: w == 'chat' ? '💬 Customer MESSAGE · ' + D : w == 'login' ? '👤 Deal login sent · ' + D : (w == 'code1' || w == 'code3') ? '🔐 DEAL CODE sent (' + w + ') · ' + D : '🤝 New deal · ' + D,
      exp: '⌛ CODE EXPIRED, send a new one · ' + D,
      ev: ({ deal_ok: '✅ Buyer got the account', deal_bad: '⚠️ WRONG ACCOUNT reported', deal_paid: '💚 Seller got the money', order_ok: '✅ Customer got the coins' }[w] || '📩 Customer update') + ' · ' + (w.startsWith('order') ? r : D),
      bx: '📧 Buyer step (' + (w || 'update') + ') · ' + D,
      payout: '💰 Seller payout account sent · ' + D,
    }[type];
    const tg = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.ADMIN_CHAT, text: text + '\nhttps://efootballet.store/admin-panel/' }),
    });
    return json({ ok: tg.ok });
  } catch (e) {
    return json({ error: 'fail' }, 500);
  }
}
