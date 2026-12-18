import { readFile } from 'node:fs/promises';
const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
const database = config.d1_databases?.find((entry) => entry.binding === 'DB');
if (!database?.database_id || database.database_id === '00000000-0000-0000-0000-000000000000' ||
    !config.vars?.VAPID_SUBJECT || config.vars.VAPID_SUBJECT.includes('replace-with-')) {
  console.error('Configure the real D1 database ID and VAPID contact before deploying. See CLOUDFLARE_DEPLOYMENT.md.');
  process.exit(1);
}
