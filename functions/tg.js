// Cloudflare Pages Function: Telegram bot -> forwards customer messages to the admin, admin replies are sent back.
export async function onRequestPost({ request, env }) {
  if (env.HOOK_SECRET && request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.HOOK_SECRET)
    return new Response('forbidden', { status: 403 });
  const u = await request.json().catch(() => null);
  const api = (method, body) => fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  // Everyone must be a member of our channel before using the bot (fails open if the bot cannot check).
  const CH = env.CHANNEL || '@eFootballETstore', CH_URL = 'https://t.me/' + CH.replace('@', '');
  const isMember = async (uid) => {
    try {
      const r = await (await api('getChatMember', { chat_id: CH, user_id: uid })).json();
      if (!r.ok) return true;
      const st = r.result.status;
      return ['creator', 'administrator', 'member'].includes(st) || (st === 'restricted' && r.result.is_member);
    } catch (e) { return true; }
  };
  const joinMsg = (chat) => api('sendMessage', { chat_id: chat,
    text: '\u{1F512} Please join our channel first to use the bot.\nቦቱን ለመጠቀም መጀመሪያ ቻናላችንን ይቀላቀሉ።',
    reply_markup: { inline_keyboard: [[{ text: '\u{1F4E2} Join eFootballET Store', url: CH_URL }], [{ text: '\u2705 I have joined', callback_data: 'joined' }]] } });
  const SITE = 'https://efootballet.store';
  const menu = (chat) => api('sendMessage', { chat_id: chat,
    text: '\u{1F44B} Welcome to eFootballET!\nThe only and biggest eFootball account marketplace in Ethiopia.\n\nChoose below, or just write your message here and our team will reply.\n\nእንኳን ደህና መጡ! በኢትዮጵያ ብቸኛውና ትልቁ የeFootball አካውንት ገበያ።\nከታች ይምረጡ፣ ወይም መልዕክትዎን እዚህ ይጻፉ፤ ቡድናችን ይመልሳል።',
    reply_markup: { inline_keyboard: [
      [{ text: '\u{1FA99} Buy Coins \u00b7 ኮይን ግዛ', url: SITE + '/?go=coins' }],
      [{ text: '\u{1F3AE} Accounts: Buy \u00b7 Sell \u00b7 Exchange', url: SITE + '/?go=accounts' }],
      [{ text: '\u{1F4AC} My messages', url: SITE + '/?msgs=1' }, { text: '\u{1F310} Website', url: SITE }],
      [{ text: '\u{1F4E2} Channel', url: CH_URL }, { text: '\u{1F465} Group', url: 'https://t.me/Efbgroupet' }],
      [{ text: '\u{1F451} Owner: @eFootballetsupport', url: 'https://t.me/eFootballetsupport' }]] } });
  const cq = u && u.callback_query;
  if (cq) {
    if (cq.data === 'joined') {
      const ok = await isMember(cq.from.id);
      await api('answerCallbackQuery', { callback_query_id: cq.id, text: ok ? 'Thank you! \u2705' : 'You have not joined yet.', show_alert: !ok });
      if (ok && cq.message) await menu(cq.message.chat.id);
    }
    return new Response('ok');
  }
  const m = u && u.message;
  if (!m) return new Response('ok');
  const admin = String(env.ADMIN_CHAT), chat = String(m.chat.id);
  const cmd = String(m.text || '').trim().split(/\s+/)[0].split('@')[0].toLowerCase();
  if (chat === admin) {
    if (cmd === '/start' || cmd === '/menu') { await menu(chat); return new Response('ok'); }
    const r = m.reply_to_message, id = r && ((r.text || r.caption || '').match(/\[(\d+)\]/) || [])[1];
    if (id && m.text) await api('sendMessage', { chat_id: id, text: m.text });
    return new Response('ok');
  }
  if (m.chat.type === 'private' && m.from && !(await isMember(m.from.id))) { await joinMsg(chat); return new Response('ok'); }
  if (cmd === '/start' || cmd === '/menu' || cmd === '/help') { await menu(chat); return new Response('ok'); }
  // Seller replies: (1) a price -> send final price (+100) to the buyer, (2) a code -> save it for the admin.
  let handled = false;
  const t = (m.text || '').trim();
  if (m.text && env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY) {
    try {
      const SB = env.SUPABASE_URL, K = env.SUPABASE_SERVICE_KEY;
      const H = { apikey: K, Authorization: 'Bearer ' + K, 'content-type': 'application/json' };
      const get = async (u) => await (await fetch(`${SB}/rest/v1/${u}`, { headers: H })).json();
      const patch = (u, b) => fetch(`${SB}/rest/v1/${u}`, { method: 'PATCH', headers: H, body: JSON.stringify(b) });
      const lk = await get(`tg_links?tg_id=eq.${m.from.id}&select=user_id`);
      if (lk && lk[0]) {
        const cats = await get(`catalog?seller_id=eq.${lk[0].user_id}&cat=eq.account&select=id,label`);
        if (Array.isArray(cats) && cats.length) {
          const ids = cats.map(c => c.id).join(',');
          const pm = t.replace(/,/g, '').match(/^(\d{3,6})\s*(birr|etb|br)?$/i);
          if (pm) {
            const pr = await get(`price_requests?catalog_id=in.(${ids})&answered=eq.false&order=id.desc&limit=1&select=catalog_id`);
            if (Array.isArray(pr) && pr[0]) {
              const cid = pr[0].catalog_id, final = Number(pm[1]) + 100, c = cats.find(x => x.id == cid);
              const reqs = await get(`price_requests?catalog_id=eq.${cid}&answered=eq.false&select=user_id`);
              for (const r of reqs) {
                const b = await get(`tg_links?user_id=eq.${r.user_id}&select=tg_id`);
                if (b && b[0]) await api('sendMessage', { chat_id: b[0].tg_id, text: `\u{1F4AC} Final price for the account (${c.label}): ${final} ETB.\nTo buy, open https://efootballet.store and tap Buy.` });
              }
              await patch(`price_requests?catalog_id=eq.${cid}&answered=eq.false`, { answered: true });
              await patch(`catalog?id=eq.${cid}`, { price: final });
              await api('sendMessage', { chat_id: chat, text: `\u2705 Price sent to the buyer. Your price: ${pm[1]} ETB.` });
              handled = true;
            }
          }
          if (!handled && /^(?=.*\d)[A-Za-z0-9]{4,10}$/.test(t)) {
            const ask = await get(`seller_asks?catalog_id=in.(${ids})&code=is.null&order=id.desc&limit=1&select=id`);
            if (Array.isArray(ask) && ask[0]) {
              await patch(`seller_asks?id=eq.${ask[0].id}`, { code: t, got_at: new Date().toISOString() });
              await api('sendMessage', { chat_id: chat, text: '\u2705 Code received. Thank you!' });
              handled = true;
            }
          }
        }
      }
    } catch (e) {}
  }
  // If the customer replies with a short code while we are waiting for one, save it on their order.
  if (!handled && /^(?=.*\d)[A-Za-z0-9]{4,10}$/.test(t) && env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY) {
    try {
      const SB = env.SUPABASE_URL, K = env.SUPABASE_SERVICE_KEY;
      const H = { apikey: K, Authorization: 'Bearer ' + K, 'content-type': 'application/json' };
      const l = await (await fetch(`${SB}/rest/v1/tg_links?tg_id=eq.${m.from.id}&select=user_id`, { headers: H })).json();
      if (l && l[0]) {
        const o = await (await fetch(`${SB}/rest/v1/orders?user_id=eq.${l[0].user_id}&code_req=is.true&kcode=is.null&order=id.desc&limit=1&select=id`, { headers: H })).json();
        if (o && o[0]) {
          await fetch(`${SB}/rest/v1/orders?id=eq.${o[0].id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ kcode: t }) });
          await api('sendMessage', { chat_id: chat, text: '✅ Code received for order #' + o[0].id + '. Thank you!' });
        }
      }
    } catch (e) {}
  }
  const who = (m.from.username ? '@' + m.from.username : m.from.first_name) + ' [' + chat + ']';
  await api('sendMessage', { chat_id: admin, text: '💬 ' + who + ':\n' + (m.text || '(media below)') });
  if (!m.text) await api('copyMessage', { chat_id: admin, from_chat_id: chat, message_id: m.message_id });
  return new Response('ok');
}
