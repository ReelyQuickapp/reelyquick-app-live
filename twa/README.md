# ReelyQuick Android app (Trusted Web Activity) — notes for Release Manager

This folder is the starting point for packaging ReelyQuick as an Android app with
Google's Bubblewrap (a Trusted Web Activity). The app shows the live site
https://app.reelyquickapp.com full-screen, so website updates reach the Android app
automatically without a new Play upload.

## What's here

- `twa-manifest.json` — Bubblewrap project settings:
  - package name: `com.reelyquickapp.app` (suggestion; confirm before the first Play upload, it can't be changed later)
  - host: `app.reelyquickapp.com`, start URL `/`, display `standalone`, portrait
  - icons from `https://app.reelyquickapp.com/icons/` (192, 512, maskable 512)
  - `enableNotifications: true` lets the web app show notifications later (Android 13+ asks the user for permission)
  - `playBilling` is **on** so the Android app can use Google Play Billing. See `PLAY_BILLING_SETUP.md`.
- `assetlinks.template.json` — template for Digital Asset Links. **Do not publish it with the placeholder values.** The live file is `public/.well-known/assetlinks.json`.

## Build (after the web changes are live on app.reelyquickapp.com)

```bash
npm i -g @bubblewrap/cli          # use 1.25.0 or newer (targets Android API 36)
cd twa
bubblewrap build                 # uses twa-manifest.json; creates the upload keystore on first run
```

If you prefer to regenerate from the live manifest:

```bash
bubblewrap init --manifest https://app.reelyquickapp.com/manifest.webmanifest
```

Keep the upload keystore (`reelyquick-upload.jks`, alias `reelyquick`) and its passwords somewhere safe and **out of git**.

## Digital Asset Links (removes the browser address bar)

The app only opens full-screen if `https://app.reelyquickapp.com/.well-known/assetlinks.json`
lists the certificate that signed the installed app. That file is published from
`public/.well-known/assetlinks.json` with the Play app signing key first, then the upload key.

1. After merge, check it: `https://app.reelyquickapp.com/.well-known/assetlinks.json` should return JSON.
   `netlify.toml` already sets its content type to `application/json`.
2. If the fingerprints ever change, update both `public/.well-known/assetlinks.json` and
   `twa/twa-manifest.json`, then ship through the normal preview → approval → merge flow.

If verification fails, the app still works but shows a browser address bar at the top.

## Offline

The website has a service worker and a styled offline page (`/offline.html`). On the very
first launch, before the service worker is installed, Chrome's own offline screen can
appear if the phone is offline. The optional "offline-first" launcher from
https://developer.chrome.com/docs/android/trusted-web-activity/offline-first can be added
later if needed.

## Google Play reviewer access

Play reviewers can unlock Pro without a purchase by entering a reviewer access code in the app's Restore Pro flow. Generate the code locally, store only `REVIEW_ACCESS_CODE_HASH` in Netlify, and revoke access by removing that variable. Full steps are in [`PLAY_REVIEW_ACCESS.md`](PLAY_REVIEW_ACCESS.md). Do not put the code or hash in git.

## Requirements to keep in mind

- New apps must target Android 16 (API 36) — Bubblewrap 1.25.0+ does this.
- Play Billing needs a payments profile and subscription products in Play Console. Follow `PLAY_BILLING_SETUP.md`.
