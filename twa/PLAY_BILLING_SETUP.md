# Google Play Billing setup for ReelyQuick

This is the Play Console checklist for **Release Manager** and **Richie**. The website at https://app.reelyquickapp.com keeps using Stripe in a normal browser. Google Play Billing is only used inside the Android app (`com.reelyquickapp.app`).

The Lead Developer will put the service-account JSON into Netlify. Do **not** paste that JSON into git, chat, or a public file.

## What you need first

- A Google Play Console developer account
- A Google payments profile linked to that Play Console account
- The Android app listing for package name `com.reelyquickapp.app`
- Access to the Google Cloud project that you will link to Play Console

If the app listing does not exist yet, create it before you create subscriptions.

## 1. Create the app in Play Console

1. Open [Google Play Console](https://play.google.com/console).
2. Click **Create app**.
3. App name: `ReelyQuick`.
4. Default language: English (United States), or the language you want on the store listing.
5. App or game: **App**.
6. Free or paid: **Free**. People should not pay to download ReelyQuick. Pro is sold inside the app.
7. Accept the declarations and create the app.
8. Confirm the package name is `com.reelyquickapp.app`. This cannot be changed later.

You can finish the store listing later. Billing products can be created as soon as the app exists.

## 2. Create the two subscriptions

Use these exact product IDs. The app looks for these IDs and will not find a product with a different ID.

| Plan | Product ID | Base plan ID | Price | AI clips each month |
| --- | --- | --- | --- | --- |
| Pro Starter | `reelyquick_starter_monthly` | `monthly` | $10.99 USD | 10 |
| Pro Plus | `reelyquick_plus_monthly` | `monthly` | $19.99 USD | 20 |

The Android app asks Google Play for those product IDs. The base plan ID `monthly` is the monthly plan under each subscription.

For each subscription:

1. In Play Console, open the ReelyQuick app.
2. Go to **Monetize → Products → Subscriptions**.
3. Click **Create subscription**.
4. Enter the product ID from the table. Do not add extra words or change spelling.
5. Name it `Pro Starter` or `Pro Plus`.
6. Add a monthly base plan with base plan ID `monthly`.
7. Set the price to $10.99 or $19.99. Play will convert that for other countries.
8. Activate the base plan, then activate the subscription.

Leave both subscriptions **active**. If a product is still a draft, the Android app cannot load its price or start a purchase.

## 3. Link a Google Cloud project

The website checks purchases with the Google Play Developer API. That API lives in a Google Cloud project.

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Create a project, or pick an existing ReelyQuick project. A clear name is `reelyquick-play`.
3. Enable **Google Play Android Developer API** for that project.
4. Back in Play Console, go to **Setup → API access** (sometimes labeled **Users and permissions → API access**).
5. Link the Google Cloud project you just chose.

Wait a few minutes after linking. New access can take a little while to show up.

## 4. Create a service account and grant it Play access

The website uses a service account, which is a robot login for servers. It is not a personal Gmail account.

1. In Google Cloud Console, open the linked project.
2. Go to **IAM & Admin → Service accounts**.
3. Click **Create service account**.
4. Name: `reelyquick-play-billing`.
5. Skip optional extra roles in Cloud if Play Console will grant access. The important permission is granted in Play Console, not as a Cloud owner role.
6. Open the new service account → **Keys → Add key → Create new key → JSON**.
7. Download the JSON file and keep it private. Anyone with this file can check purchases for the app.
8. Copy the service account email. It looks like `reelyquick-play-billing@PROJECT.iam.gserviceaccount.com`.
9. In Play Console, go to **Users and permissions**.
10. Invite the service account email.
11. Give it access to the ReelyQuick app, with permission to **View financial data** and **Manage orders and subscriptions**. Those permissions let the server read a purchase and acknowledge it.
12. Send the invite / save.

Do not commit the JSON file. Do not put it in `twa/`, `public/`, or any other folder in this repo.

## 5. Put the JSON key in Netlify (Lead Developer)

The Lead Developer sets this environment variable on the Netlify site. Release Manager and Richie do not need to paste the key into the website code.

- Variable name: `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`
- Value: the entire contents of the downloaded JSON file
- Scope: **Functions** (the server needs it; the public website does not)

If this variable is missing, Play purchases return a clear “Play billing not configured” error. Stripe checkout in a normal browser is unchanged.

Do not add this value to `netlify.toml` or any public file.

## 6. Optional: Real-time developer notifications

This step is optional. Without it, the server still re-checks Google Play when someone uses Pro. Notifications just make cancel and expiry show up faster.

1. In the linked Google Cloud project, create a Pub/Sub topic, for example `play-billing-rtdn`.
2. In Play Console, open **Monetize → Monetization setup**.
3. Under **Real-time developer notifications**, set the topic name to `projects/PROJECT_ID/topics/play-billing-rtdn`.
4. Send a test notification from Play Console and confirm it is published.
5. Create a Pub/Sub **push** subscription that delivers to:

   `https://app.reelyquickapp.com/.netlify/functions/play-rtdn`

6. Turn on authentication for that push subscription.
7. Set the audience to the same function URL, or another audience string you choose.
8. Ask the Lead Developer to set Netlify env var `GOOGLE_PLAY_RTDN_AUDIENCE` to that audience. If this variable is set, the function rejects pushes whose Google token audience does not match.

Until RTDN is set up, skip this section. Nothing else in Play Billing depends on it.

## 7. Android app rebuild

Play Billing in the Trusted Web Activity needs the Bubblewrap flag that is now on in `twa/twa-manifest.json`:

```json
"playBilling": {
  "enabled": true
}
```

After the website changes are live:

1. Rebuild with Bubblewrap (`bubblewrap update` then `bubblewrap build`).
2. Upload the new `.aab` to an internal testing track.
3. Add license testers in Play Console so test purchases are not charged.
4. Install the app from Play, not from a sideloaded APK, then try Starter, Plus, Restore purchases, and Manage subscription.

Digital Asset Links still need the Play signing certificate before the app opens without a browser bar. That step is unchanged and is described in `twa/README.md`.

## What only works after the Play Console app exists

These cannot be fully tested until the listing, subscriptions, service account, and a Play-installed build are all in place:

- Real `getDigitalGoodsService()` inside the Trusted Web Activity
- Localized Play prices from the two subscription products
- A real Google Play purchase sheet
- Server checks against the live Google Play Developer API
- Acknowledge, restore, cancel, and expiry on a real purchase
- Optional RTDN delivery from Play to Netlify
