import webpush from 'web-push';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';

const directory = resolve(process.env.PERSONIOMG_DATA_DIR || '.personiomg-data');
const filename = resolve(directory, 'push.json');
const hash = (value) => createHash('sha256').update(value).digest('hex');
let store;
let initializing;
let queue = Promise.resolve();
let sending = false;
async function initialize() {
  if (store) return store;
  if (initializing) return initializing;
  initializing = initializeStore();
  try { return await initializing; } finally { initializing = null; }
}
async function initializeStore() {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try { store = JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    store = { vapid: webpush.generateVAPIDKeys(), devices: {} };
    await persist();
  }
  return store;
}
function persist() {
  const operation = queue.catch(() => {}).then(async () => {
    const temporary = filename + '.tmp';
    await writeFile(temporary, JSON.stringify(store), { mode: 0o600 });
    await rename(temporary, filename);
  });
  queue = operation;
  return operation;
}
function allowedEndpoint(value) {
  try {
    const url = new URL(value);
    const hosts = ['fcm.googleapis.com', 'push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com'];
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') &&
      hosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host));
  } catch { return false; }
}
function validSubscription(sub) {
  return sub && allowedEndpoint(sub.endpoint) && typeof sub.keys?.p256dh === 'string' && /^[A-Za-z0-9_-]{80,100}$/.test(sub.keys.p256dh) &&
    typeof sub.keys?.auth === 'string' && /^[A-Za-z0-9_-]{20,30}$/.test(sub.keys.auth);
}
function authorized(device, token) {
  if (!device || typeof token !== 'string' || token.length !== 64) return false;
  return timingSafeEqual(Buffer.from(device.tokenHash, 'hex'), Buffer.from(hash(token), 'hex'));
}
async function body(request) {
  let value = '';
  for await (const chunk of request) {
    value += chunk;
    if (value.length > 65536) throw new Error('Request too large');
  }
  return JSON.parse(value || '{}');
}
function reply(response, code, value) {
  response.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}
export async function handlePush(request, response, pathname) {
  if (!pathname.startsWith('/api/push/')) return false;
  try {
    await initialize();
    if (request.method === 'GET' && pathname === '/api/push/key') {
      reply(response, 200, { publicKey: store.vapid.publicKey }); return true;
    }
    if (request.method !== 'POST') { reply(response, 405, { error: 'Method not allowed' }); return true; }
    // Browser requests must come from this application origin.
    const origin = request.headers.origin;
    const expected = process.env.PERSONIOMG_ORIGIN;
    if (origin && (expected ? origin !== expected : new URL(origin).host !== request.headers.host)) {
      reply(response, 403, { error: 'Origin rejected' }); return true;
    }
    const input = await body(request);
    if (pathname === '/api/push/register') {
      if (!validSubscription(input.subscription)) { reply(response, 400, { error: 'Unsupported push subscription' }); return true; }
      const id = randomBytes(16).toString('hex');
      const token = randomBytes(32).toString('hex');
      store.devices[id] = { subscription: input.subscription, tokenHash: hash(token), jobs: {} };
      await persist();
      reply(response, 201, { id, token }); return true;
    }
    const device = store.devices[input.id];
    if (!authorized(device, input.token)) { reply(response, 403, { error: 'Device not authorized' }); return true; }
    if (pathname === '/api/push/sync') {
      if (!Array.isArray(input.jobs) || input.jobs.length > 500 || input.jobs.some((job) =>
        !job || typeof job.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(job.id) || !Number.isFinite(Date.parse(job.at)))) {
        reply(response, 400, { error: 'Invalid schedule' }); return true;
      }
      const jobs = {};
      for (const job of input.jobs) {
        const old = device.jobs[job.id];
        jobs[job.id] = old?.at === job.at ? old : { at: job.at, sent: false };
      }
      device.jobs = jobs;
      await persist(); reply(response, 200, { ok: true }); return true;
    }
    if (pathname === '/api/push/unregister') {
      delete store.devices[input.id]; await persist(); reply(response, 200, { ok: true }); return true;
    }
    reply(response, 404, { error: 'Unknown endpoint' });
  } catch (error) { console.error('Push request failed:', error.message); if (!response.headersSent) reply(response, 400, { error: 'Push request failed' }); }
  return true;
}
export async function deliverDue() {
  if (sending) return;
  sending = true;
  try {
    await initialize();
    const vapidDetails = { ...store.vapid, subject: process.env.PERSONIOMG_VAPID_SUBJECT || 'mailto:admin@example.com' };
    for (const [id, device] of Object.entries(store.devices)) {
      for (const [jobId, job] of Object.entries(device.jobs)) {
        const age = Date.now() - Date.parse(job.at);
        if (job.sent || age < 0) continue;
        if (age > 15 * 60 * 1000) { job.sent = true; await persist(); continue; }
        try {
          await webpush.sendNotification(device.subscription, JSON.stringify({ id: jobId }), { vapidDetails, TTL: 300, timeout: 10000 });
          job.sent = true; await persist();
        } catch (error) {
          if (error.statusCode === 404 || error.statusCode === 410) {
            delete store.devices[id]; await persist(); break;
          }
          console.error('Push delivery failed:', error.statusCode || error.message);
        }
      }
    }
  } finally { sending = false; }
}
