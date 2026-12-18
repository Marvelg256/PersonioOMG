# Cloudflare pilot

The Worker serves the app, stores push subscriptions and reminder times in D1, and checks due jobs every minute using a Cron Trigger. Commitments and history remain in browser IndexedDB. Push delivery depends on the push provider and may be delayed. The Worker skips reminders more than 15 minutes late.

## Prepare locally

Run `npm ci` and `npm run build:cloudflare` from this folder. The build copies only public app files and creates the D1 migration. The Node preview remains available with `npm start`.

For local Wrangler development, run `npm run cloudflare:keys` to create a private `.dev.vars` file. Set a strong `PILOT_PASSWORD` there and use a monitored contact for `VAPID_SUBJECT` in your local Wrangler configuration. The key command refuses to overwrite an existing file. Run `npm run cloudflare:dev`. Local scheduled events can be invoked through Wrangler's `/cdn-cgi/handler/scheduled` endpoint. Real push delivery requires a supported browser and a reachable HTTPS deployment.

## Deploy when ready

1. Sign in to Cloudflare through Wrangler. Create a D1 database named `personiomg-pilot` with `npx wrangler d1 create personiomg-pilot`. Put its ID in `wrangler.jsonc` and replace the VAPID contact with a monitored address.
2. Run `npm run build:cloudflare` and `npx wrangler d1 migrations apply personiomg-pilot --remote`.
3. Generate VAPID keys locally. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `PILOT_PASSWORD` as Worker secrets using `npx wrangler secret put NAME` for each. Keep the same keys across deployments so existing subscriptions remain valid. The pilot username is `pilot`.
4. Run `npm run cloudflare:deploy` when ready to publish. Verify the HTTPS address, password prompt, Cron Trigger and D1 binding in the dashboard.
5. On Android Chrome and an iPhone Home Screen web app, enable push in Settings, create a timed commitment with a device notification, close the app and check delivery and the link back to the commitment. Check edits, cancellation, quiet hours and offline reopening.

The shared password is for a small invited pilot. Cloudflare usage limits apply. Add individual accounts, abuse controls, monitoring and a retention policy before a public launch. Offline changes reach D1 when the app reconnects and opens.
