import { buildPushPayload } from '@block65/webcrypto-web-push';

const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
const random = (size) => hex(crypto.getRandomValues(new Uint8Array(size)));
const digest = async (value) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
const idPattern = /^[a-zA-Z0-9_-]{1,100}$/;
function validSubscription(sub) {
  try {
    const url = new URL(sub.endpoint);
    const hosts = ['fcm.googleapis.com', 'push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com'];
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
      hosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host)) &&
      /^[A-Za-z0-9_-]{80,100}$/.test(sub.keys?.p256dh) && /^[A-Za-z0-9_-]{20,30}$/.test(sub.keys?.auth);
  } catch { return false; }
}
async function api(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/push/key' && request.method === 'GET') {
    return env.VAPID_PUBLIC_KEY ? json({ publicKey: env.VAPID_PUBLIC_KEY }) : json({ error: 'Push not configured' }, 503);
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (request.headers.get('Origin') !== url.origin || !request.headers.get('Content-Type')?.startsWith('application/json')) return json({ error: 'Origin rejected' }, 403);
  if (Number(request.headers.get('Content-Length') || 0) > 65536) return json({ error: 'Request too large' }, 413);
  const raw = await request.text();
  if (raw.length > 65536) return json({ error: 'Request too large' }, 413);
  let input;
  try { input = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400); }
  if (!input || typeof input !== 'object') return json({ error: 'Invalid input' }, 400);
  if (url.pathname === '/api/push/register') {
    if (!validSubscription(input.subscription)) return json({ error: 'Unsupported subscription' }, 400);
    const id = random(16), token = random(32);
    await env.DB.prepare('INSERT INTO devices (id, token_hash, subscription, created_at) VALUES (?, ?, ?, ?)')
      .bind(id, await digest(token), JSON.stringify(input.subscription), Date.now()).run();
    return json({ id, token }, 201);
  }
  if (!/^[a-f0-9]{32}$/.test(input.id || '') || !/^[a-f0-9]{64}$/.test(input.token || '')) return json({ error: 'Unauthorized' }, 403);
  const device = await env.DB.prepare('SELECT token_hash FROM devices WHERE id = ?').bind(input.id).first();
  if (!device || device.token_hash !== await digest(input.token)) return json({ error: 'Unauthorized' }, 403);
  if (url.pathname === '/api/push/unregister') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM jobs WHERE device_id = ?').bind(input.id),
      env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(input.id)
    ]);
    return json({ ok: true });
  }
  if (url.pathname !== '/api/push/sync') return json({ error: 'Not found' }, 404);
  if (!Array.isArray(input.jobs) || input.jobs.length > 90 || input.jobs.some((job) =>
    !job || typeof job.id !== 'string' || !idPattern.test(job.id) || !Number.isFinite(Date.parse(job.at)))) return json({ error: 'Invalid schedule' }, 400);
  const ids = new Set(input.jobs.map((job) => job.id));
  if (ids.size !== input.jobs.length) return json({ error: 'Duplicate jobs' }, 400);
  // Replace the schedule atomically while preserving delivery state for unchanged times.
  const statements = [env.DB.prepare('DELETE FROM jobs WHERE device_id = ? AND id NOT IN (SELECT value FROM json_each(?))').bind(input.id, JSON.stringify([...ids]))];
  for (const job of input.jobs) {
    statements.push(env.DB.prepare('INSERT INTO jobs (device_id, id, due_at) VALUES (?, ?, ?) ON CONFLICT(device_id, id) DO UPDATE SET sent = CASE WHEN due_at = excluded.due_at THEN sent ELSE 0 END, lease_until = CASE WHEN due_at = excluded.due_at THEN lease_until ELSE 0 END, due_at = excluded.due_at')
      .bind(input.id, job.id, Date.parse(job.at)));
  }
  await env.DB.batch(statements);
  return json({ ok: true });
}
async function deliver(env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) throw new Error('VAPID secrets are not configured');
  const now = Date.now();
  const due = await env.DB.prepare('SELECT j.device_id, j.id, j.due_at, d.subscription FROM jobs j JOIN devices d ON d.id = j.device_id WHERE j.sent = 0 AND j.due_at <= ? AND j.due_at >= ? AND j.lease_until <= ? ORDER BY j.due_at LIMIT 25')
    .bind(now, now - 900000, now).all();
  for (const job of due.results) {
    const claim = await env.DB.prepare('UPDATE jobs SET lease_until = ? WHERE device_id = ? AND id = ? AND due_at = ? AND sent = 0 AND lease_until <= ?')
      .bind(now + 60000, job.device_id, job.id, job.due_at, now).run();
    if (!claim.meta.changes) continue;
    try {
      const sub = JSON.parse(job.subscription);
      if (!validSubscription(sub)) throw new Error('Invalid stored subscription');
      const payload = await buildPushPayload({ data: JSON.stringify({ id: job.id }), options: { ttl: 300 } }, sub, {
        subject: env.VAPID_SUBJECT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY
      });
      const response = await fetch(sub.endpoint, { ...payload, redirect: 'error' });
      if (response.status === 404 || response.status === 410) {
        await env.DB.batch([
          env.DB.prepare('DELETE FROM jobs WHERE device_id = ?').bind(job.device_id),
          env.DB.prepare('DELETE FROM devices WHERE id = ?').bind(job.device_id)
        ]);
      } else if (response.ok) {
        await env.DB.prepare('UPDATE jobs SET sent = 1, lease_until = 0 WHERE device_id = ? AND id = ? AND due_at = ?')
          .bind(job.device_id, job.id, job.due_at).run();
      } else console.warn('Push service status', response.status);
    } catch { console.warn('Push delivery failed'); }
  }
  await env.DB.prepare('DELETE FROM jobs WHERE due_at < ?').bind(now - 86400000).run();
}
export default {
  async fetch(request, env) {
    if (!env.PILOT_PASSWORD) return new Response('Pilot access is not configured.', { status: 503 });
    const authorization = request.headers.get('Authorization') || '';
    let credentials = '';
    try { if (authorization.startsWith('Basic ')) credentials = atob(authorization.slice(6)); } catch {}
    if (await digest(credentials) !== await digest('pilot:' + env.PILOT_PASSWORD)) {
      return new Response('Private PersonioOMG pilot', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="PersonioOMG pilot", charset="UTF-8"', 'Cache-Control': 'no-store' } });
    }
    if (new URL(request.url).pathname.startsWith('/api/')) {
      try { return await api(request, env); } catch { return json({ error: 'Service unavailable' }, 503); }
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(deliver(env));
  }
};
