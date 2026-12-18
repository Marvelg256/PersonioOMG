# Private HTTPS pilot

The deployment uses one Node process for the app and scheduler, a persistent volume for push subscriptions and keys, and Caddy for HTTPS and pilot password protection. The local preview remains available separately.

## Host prerequisites

- A Linux host with Docker Engine and Compose, a public IP, and a DNS name pointing to it.
- Inbound TCP ports 80 and 443 available to Caddy. Keep the app container private.
- A private copy of this app directory on the host. Exclude `node_modules`, `.personiomg-data`, and local environment files when transferring source.
- A monitored contact address for the Web Push VAPID subject.

## Configure and start

1. Copy `pilot.env.example` to `.env`. Set the domain, pilot username and contact address.
2. Generate a password hash with `docker run --rm -it caddy:2-alpine caddy hash-password`. Put the resulting hash in `PILOT_PASSWORD_HASH` in `.env`, enclosed in single quotes. Share the password with invited participants through a private channel.
3. Run `docker compose --env-file .env -f compose.pilot.yml config --quiet` to check configuration. Start with `docker compose --env-file .env -f compose.pilot.yml up -d --build`.
4. Open the HTTPS domain and authenticate. Caddy obtains and renews the certificate when DNS and ports are reachable. Check the app settings for offline readiness.
5. Keep `push_data` and `caddy_data` volumes persistent across updates. Back up the push volume privately. It contains the VAPID private key and subscriptions. Avoid running multiple app replicas with the file store.

## Phone walkthrough

1. Open the HTTPS address on Android Chrome or iPhone Safari. On iPhone, add it to the Home Screen and launch from there.
2. In Settings, enable push and grant permission. Create a commitment with a start time a few minutes ahead and select the device notification option.
3. Close the app. Check whether the notification arrives and whether tapping it opens the correct commitment. Repeat with a changed time, a cancelled commitment, quiet hours and a device restart.
4. Reopen offline after the initial online load. Confirm local data and the app shell are available. Reconnect and check schedule synchronization.

## Operational limits

This is a small private pilot configuration. Push delivery depends on the running server, browser permission, network and push provider. Changes made while offline reach the server only after the app reconnects. An old server job can still fire before that sync. Remove push while connected to cancel server jobs.

The file store and shared pilot password suit a limited evaluation. Before a public release, replace them with per-user authorization, a durable transactional database, rate limits, monitoring, backups and a retention policy.
