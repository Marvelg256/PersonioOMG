# PersonioOMG mobile-first prototype

This is an installable web app with a Node push scheduling service. It is designed for phone screens first and also adapts to a Mac or desktop browser.

## Run it

Run `npm test` to check local storage migration, recovery, stale-tab protection, and lossless compression using an isolated IndexedDB emulator.

## Local recovery

Each successful save retains the preceding snapshot on the same device. Settings offers recovery of the previous copy and, after a recovery, the copy replaced by that recovery. If a save fails, the warning offers a download of the attempted snapshot. Another open tab cannot overwrite a newer saved revision. Export regular backups to a trusted location because browser storage and its recovery copies can be removed together.

Run `npm ci` and then `npm start` in this folder, then open `http://127.0.0.1:4173`. Localhost enables the offline app shell. Phone installation and push require an HTTPS deployment.

## Push scheduling

The locally prepared Cloudflare alternative is documented in [CLOUDFLARE_DEPLOYMENT.md](CLOUDFLARE_DEPLOYMENT.md). Its Worker and D1 routes passed local smoke checks. Hosting and real device delivery remain pending.

For a private HTTPS deployment, follow [PILOT_DEPLOYMENT.md](PILOT_DEPLOYMENT.md). The included Compose configuration runs the scheduler with persistent storage behind Caddy.

Open Settings → Enable push, grant notification permission, and select a device notification on a timed commitment. The server stores a push subscription, a device token hash, and reminder IDs and UTC times. Push messages use a general notification and the commitment ID. The server generates VAPID keys on first use and stores them in `.personiomg-data/push.json`. Keep this directory private and persistent. Set `PERSONIOMG_DATA_DIR` to a private persistent directory, `PERSONIOMG_ORIGIN` to the exact HTTPS origin, and `PERSONIOMG_VAPID_SUBJECT` to a monitored mailto address or HTTPS contact URL for deployment.

The scheduler must remain running. It skips jobs more than 15 minutes late and removes expired subscriptions when the push service reports them gone. Changes made offline sync when the app reconnects and opens. Removing push requires a connection to cancel server jobs. This file-backed single-process service is a pilot foundation. Public deployment needs HTTPS, access controls, rate limits, durable database storage and job monitoring. iPhone push requires a supported Home Screen web app.

## What works

- Capture Action, Guardrail, Keep in mind, and Practice commitments.
- Set a “start by” time and preview the exact check-in message.
- Receive an in-app follow-through prompt when the time arrives; optionally enable a browser system notification.
- Keep items on Today or save them without a fixed time.
- Edit a saved commitment from its detail sheet and archive it out of the active list.
- Choose a specific day this week or any future date, with an optional start time.
- Adjust a plan to a new date and optional time, inspect dated activity history, and restore archived commitments from the profile menu.
- Mark commitments done, partly done, moved, protected, changed, or no longer needed.
- Use the recovery choices to move, shrink, or keep a commitment visible.
- Review the day and save a reflection.
- Review commitments for today, the current week, the current month, or one selected date.
- Keep commitment data and its activity history in an IndexedDB database on this device.
- Migrate existing browser-saved commitments into IndexedDB, verify the copy, then remove the old copy.
- Store snapshots as compact JSON and apply lossless gzip compression when a snapshot is large enough and compression reduces its size.
- Export a portable JSON backup with commitments, reflection, and activity history; restore a validated backup after confirming it will replace this device’s current data.
- Cache the app shell for offline access after its first successful load over localhost or HTTPS.

## Install on Android and iPhone

This is one installable web app for both platforms, not separate native Android and iOS apps. To install it on a phone, first host it at an HTTPS address. Then:

- **Android:** open the HTTPS address in Chrome and choose **Install app** or **Add to Home screen** from the browser menu.
- **iPhone:** open the HTTPS address, use the browser's Share menu, and choose **Add to Home Screen**. Safari is the recommended path.

The app stores commitments and history in that browser on that device. Android and iPhone do not sync their data with each other in v0.1. The current `localhost` preview is only available on this computer and cannot be installed from a phone. Browser storage is not an encrypted backup or cloud sync.

Existing v0.1 LocalStorage data is copied into IndexedDB and read back for an exact JSON match before the old key is removed. Snapshots use gzip only above 4 KB and only when it reduces the stored payload by at least 8%; smaller data stays compact plain JSON to avoid compression overhead. Compression is lossless: it does not remove titles, notes, dates, states, or history. The status label tooltip shows the latest payload size. This is a storage-size optimization, not encryption.

Use the profile button to download a JSON backup or restore one. The backup contains readable personal information and is not encrypted; store it somewhere private. Restore checks the file and asks before replacing the current device data. Make a fresh export first if you may want to return to the current copy.

The profile settings show whether the offline app files have been cached. After the first successful online load, the service worker can serve the app shell offline. Check-ins can be paused or held during quiet hours in settings. Held check-ins become eligible when the app is open outside quiet hours.

The recommended mobile pilot is an HTTPS PWA with Web Push and a scheduling server. On iPhone, Web Push requires a supported Home Screen web app on iOS 16.4 or later. Push subscriptions, scheduling, and delivery are still to be built. The server design should minimize personal data in push payloads. See [Apple’s Web Push guidance](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).

Review periods include commitments captured, planned, or updated during the selected period. Reports use recorded activity to show the status at the end of the selected period. Older commitments without a complete activity history may show their latest known status. Open a commitment to see its recorded activity.

## Prototype boundaries

This version has no account, cloud sync, native app, calendar connection, or multi-device data sharing. The “saved on this device” label is accurate for this prototype. A Mac user and a phone user do not share the same local data yet. The browser timer runs while the app page is active; after a closed app is opened again, overdue commitments are surfaced then. Reliable closed-app local reminder scheduling needs native mobile scheduling or a push service, which this prototype does not provide. Real Android and iOS device checks are still required before calling the v0.1 experience complete.

The interface uses system fonts and has no runtime font or library dependency. All primary actions and stored commitments work without a network connection once the app shell has been cached.

## Product distinction being tested

A basic alarm tells you that a time arrived. PersonioOMG tries to reconnect that time to the specific commitment and keep the commitment visible until you choose what happened. The check-in offers an action, a smaller next step, a plan change, or an intentional decision to leave it open. This is a product hypothesis, not a proven competitive advantage; many existing planners have reminder and rescheduling features too.
