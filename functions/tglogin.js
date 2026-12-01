// Telegram login for eFootballET: verifies Telegram's signed data, then creates/signs in a Supabase user.
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export async function onRequestPost({ request, env }) {
  const u = await request.json().catch(() => null);
  if (!u || !u.hash || !u.id || !u.auth_date) return J({ error: 'Bad request' }, 400);
  const enc = new TextEncoder();
  const data = Object.keys(u).filter(k => k !== 'hash').sort().map(k => k + '=' + u[k]).join('\n');
  const k0 = await crypto.subtle.digest('SHA-256', enc.encode(env.BOT_TOKEN));
  const key = await crypto.subtle.importKey('raw', k0, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = hex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
  if (sig !== u.hash || Date.now() / 1000 - Number(u.auth_date) > 86400) return J({ error: 'Telegram verification failed' }, 401);
  const SB = env.SUPABASE_URL, K = env.SUPABASE_SERVICE_KEY;
  const H = { apikey: K, ...(String(K).startsWith('eyJ') ? { Authorization: 'Bearer ' + K } : {}), 'content-type': 'application/json' };
  const ex = await (await fetch(`${SB}/rest/v1/tg_links?tg_id=eq.${encodeURIComponent(u.id)}&select=user_id`, { headers: H })).json();
  const email = `tg${u.id}@telegram.efootballet.app`;
  const pw = hex(await crypto.subtle.digest('SHA-256', enc.encode(env.TG_PASS_SECRET + ':' + u.id)));
  // This Telegram is already linked to a real account (email/Google): sign in AS that account.
  const linked = Array.isArray(ex) && ex.length ? ex[0].user_id : null;
  if (linked) {
    const ur = await (await fetch(`${SB}/auth/v1/admin/users/${linked}`, { headers: H })).json().catch(() => ({}));
    if (ur && ur.email && ur.email !== email) {
      const gl = await (await fetch(`${SB}/auth/v1/admin/generate_link`, { method: 'POST', headers: H,
        body: JSON.stringify({ type: 'magiclink', email: ur.email }) })).json().catch(() => ({}));
      const th = gl.hashed_token || (gl.properties && gl.properties.hashed_token);
      if (th) {
        const vr = await (await fetch(`${SB}/auth/v1/verify`, { method: 'POST', headers: { apikey: K, 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'magiclink', token_hash: th }) })).json().catch(() => ({}));
        if (vr.access_token) return J({ access_token: vr.access_token, refresh_token: vr.refresh_token });
      }
      return J({ error: 'Could not log in to the account linked to this Telegram. Log in with your email or Google instead.' }, 409);
    }
  }
  await fetch(`${SB}/auth/v1/admin/users`, { method: 'POST', headers: H,
    body: JSON.stringify({ email, password: pw, email_confirm: true, user_metadata: { tg: u.username ? '@' + u.username : u.first_name } }) });
  const r = await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: 'POST', headers: H, body: JSON.stringify({ email, password: pw }) });
  let s = await r.json().catch(() => ({}));
  const why = String(s.error_description || s.msg || s.error || '').slice(0, 120);
  if (!s.access_token) {
    // Password sign-in failed (e.g. the secret changed): sign in with a one-time link instead.
    const gl = await (await fetch(`${SB}/auth/v1/admin/generate_link`, { method: 'POST', headers: H,
      body: JSON.stringify({ type: 'magiclink', email }) })).json().catch(() => ({}));
    const th = gl.hashed_token || (gl.properties && gl.properties.hashed_token);
    if (th) s = await (await fetch(`${SB}/auth/v1/verify`, { method: 'POST', headers: { apikey: K, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'magiclink', token_hash: th }) })).json().catch(() => ({}));
  }
  if (!s.access_token || !s.user) return J({ error: 'Login failed' + (why ? ' (' + why + ')' : ' (check SUPABASE_URL / SUPABASE_SERVICE_KEY)') }, 500);
  if (Array.isArray(ex) && ex.length && ex[0].user_id !== s.user.id)
    return J({ error: 'This Telegram is already linked to another account. Log in with that account.' }, 409);
  await fetch(`${SB}/rest/v1/tg_links?on_conflict=user_id`, { method: 'POST', headers: { ...H, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ user_id: s.user.id, tg_id: u.id, username: u.username || null, first_name: u.first_name || null, photo_url: u.photo_url || null }) });
  return J({ access_token: s.access_token, refresh_token: s.refresh_token });
}
