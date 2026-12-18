import webpush from 'web-push';
import { writeFile } from 'node:fs/promises';
const keys = webpush.generateVAPIDKeys();
// Refuse to overwrite existing credentials.
await writeFile(new URL('../.dev.vars', import.meta.url),
  `VAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\nPILOT_PASSWORD=`, { flag: 'wx', mode: 0o600 });
console.log('Created .dev.vars with VAPID keys. Set PILOT_PASSWORD locally. Keep this file private.');
