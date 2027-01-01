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
  - `playBilling` is **off** for now. Phase 2 turns it on for Google Play Billing.
- `assetlinks.template.json` — template for Digital Asset Links. **Do not publish it with the placeholder values.**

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

Keep the keystore (`android.keystore`) and its passwords somewhere safe and **out of git**.

## Digital Asset Links (removes the browser address bar)

The app only opens full-screen if `https://app.reelyquickapp.com/.well-known/assetlinks.json`
lists the certificate that signed the installed app. That file is intentionally **not**
in `public/` yet, because the fingerprints don't exist until the Play signing key exists.

1. Upload the first `.aab` to Play Console (internal testing is fine).
2. In Play Console go to **Test and release → Setup → App signing** and copy the
   **App signing key certificate** SHA-256 fingerprint.
3. Also copy the **Upload key certificate** SHA-256 (or run
   `keytool -list -v -keystore android.keystore -alias reelyquick`).
4. Fill both into `assetlinks.template.json` and save it as
   `public/.well-known/assetlinks.json` in the repo, then ship it through the normal
   preview → approval → merge flow.
5. Check it: `https://app.reelyquickapp.com/.well-known/assetlinks.json` should return JSON.
   `netlify.toml` already sets its content type to `application/json`.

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
- Play Billing (Phase 2) needs a payments profile and subscription products in Play Console.
