# Primpy on phones: installable web app + App Store / Google Play apps

Primpy ships three ways from one codebase:

| | What it is | Push reminders via |
|---|---|---|
| **Website** | primpy.app in any browser | Web push (FCM + `public/sw.js`), where the browser supports it |
| **Installable web app (PWA)** | "Install Primpy" / "Add to Home Screen" | Web push (Android, desktop; iOS 16.4+ only once added to the Home Screen) |
| **Store apps** | Capacitor wrappers in `android/` and `ios/` around the same built `dist/` | Native push (`@capacitor/push-notifications`) → FCM |

All three store the device's FCM token in `users/{uid}/private/push` (owner-only, see the APP block in
`firestore.rules`) and get the same reminders from `primpy_sendBookingReminders`.

## 1. The PWA (nothing to set up beyond deploying the site)

- `public/manifest.webmanifest`, icons in `public/icons/` (generated from `public/favicon.svg` by
  `npm run icons`, which also rewrites the Android/iOS launcher icons and splash screens).
- `public/sw.js` is the **only** service worker (scope `/`): network-first pages with an offline shell
  fallback, cache-first hashed `/assets/*`, never caches Firestore/Auth/Functions/Spot Slots/PostHog or any
  non-GET request. Firebase Messaging uses this same registration (`getToken({ serviceWorkerRegistration })`),
  so there is no separate `firebase-messaging-sw.js`. Bump `VERSION` in `sw.js` when you change its caching rules.
- Registered only in production builds, never in `vite dev` and never inside the store apps.
- Install prompt: `src/pwa/InstallPrompt.tsx` (from the 2nd page view, not on venue/booking/business pages;
  dismissal remembered in `localStorage` `primpy:installPrompt`).

### Web push setup
1. Firebase console → Project settings → **Cloud Messaging** → Web configuration → Web Push certificates →
   **Generate key pair**. Put the public key in `VITE_FIREBASE_VAPID_KEY` (Cloudflare build env + `.env`).
2. `VITE_FIREBASE_APP_ID` must be set (a Web app registered in the Firebase project).
3. Without either, all push UI is hidden on the web (the rest of the app is unaffected).

## 2. Accounts you need

- **Apple Developer Program** (£79/US$99 a year), enrolled as an organisation (needs a D-U-N-S number) so the
  seller name reads "Primpy …" rather than a person. Access to **App Store Connect**.
- **Google Play Console** ($25 one-off), organisation account (D-U-N-S + identity verification; new personal
  accounts must run a 12-tester, 14-day closed test before production — organisation accounts skip that).
- A **Mac with Xcode 16+** for iOS builds (or a cloud Mac / CI such as Xcode Cloud, Codemagic, Ionic Appflow).
- **Android Studio** (or the Android SDK + JDK 21) for Android builds. Not available in the environment
  this was built in, so `./gradlew assembleDebug` has not been run yet.

## 3. One-time project setup

**Choose the real app id first.** `capacitor.config.ts` uses `com.primpy.app` as a **placeholder**. Once an app is
uploaded to either store the id can never change. If you change it, also change `applicationId`/`namespace` in
`android/app/build.gradle`, the Java package folder under `android/app/src/main/java/`, `package_name` in
`android/app/src/main/res/values/strings.xml`, and the Bundle Identifier in Xcode.

### Firebase (same project as the web app: currentlyremote-snip)
1. Firebase console → Project settings → **Add app → Android**, package name = the app id.
   Download **`google-services.json`** → `android/app/google-services.json`. The Gradle build applies the
   Google Services plugin automatically when that file exists (see `android/app/build.gradle`).
   Add the SHA-1/SHA-256 of your debug and upload keys if you later use Google sign-in.
2. **Add app → iOS**, bundle id = the app id. Download **`GoogleService-Info.plist`**, drag it into Xcode under
   `App/App` (tick "Copy items if needed" and the App target).
3. **APNs key** (needed for any iOS push): developer.apple.com → Certificates, IDs & Profiles → **Keys** → "+" →
   enable *Apple Push Notifications service (APNs)* → download the `.p8` (only downloadable once) and note the
   Key ID and your Team ID. Firebase console → Project settings → Cloud Messaging → *Apple app configuration* →
   **Upload APNs authentication key** (.p8 + Key ID + Team ID).

Whether these two config files are committed is your call: they're public client config (like the web config in
`.env.example`), but some teams keep them out of git. They are not in the repo today.

### iOS project (on the Mac)
`ios/` was generated here with Capacitor 8, which uses **Swift Package Manager** (no CocoaPods).
```bash
npm ci
npm run cap:ios          # = vite build + cap sync + open Xcode
```
In Xcode:
1. *App* target → **Signing & Capabilities**: pick your Team, set the Bundle Identifier, then **+ Capability →
   Push Notifications** and **+ Capability → Background Modes → Remote notifications**.
2. **File → Add Package Dependencies…** → `https://github.com/firebase/firebase-ios-sdk` → add **FirebaseMessaging**
   (FirebaseCore comes with it) to the *App* target. `AppDelegate.swift` already contains the code that hands the
   **FCM** token (instead of the raw APNs token) to the Capacitor plugin; it switches on automatically once the
   package and `GoogleService-Info.plist` are present (`#if canImport(FirebaseMessaging)`). Without them, iOS
   would store an APNs token that FCM rejects (the reminder job prunes it), i.e. no iOS push.
3. Run on a real device (the simulator can't receive remote push on older Xcode versions).

If `ios/` ever needs regenerating: `rm -rf ios && npx cap add ios && npm run icons`, then re-apply the
`AppDelegate.swift` push block from git history.

### Android project
```bash
npm ci
npm run cap:android      # = vite build + cap sync + open Android Studio
# or headless:
npm run cap:sync && cd android && ./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk
```
Android 13+ asks for the notification permission when the user turns reminders on (the plugin declares
`POST_NOTIFICATIONS`). Release builds: create an upload keystore (`keytool -genkey -v -keystore upload.jks …`),
configure `signingConfigs` (keep the keystore and passwords out of git), then `./gradlew bundleRelease` → `.aab`,
and enrol in **Play App Signing**.

### Every release
`npm run cap:sync` after each web change: the store apps bundle `dist/` on-device, so web deploys do **not** update
them. Bump `versionCode`/`versionName` (android/app/build.gradle) and the Xcode *Version*/*Build* each upload.
Build with the production `.env` (real Firebase config + `VITE_FIREBASE_VAPID_KEY` isn't needed for the apps).

## 4. How push works in the apps

`src/pwa/push.ts`: `Capacitor.isNativePlatform()` → `@capacitor/push-notifications` (`requestPermissions` →
`register` → `registration` event = FCM token) → saved as `{ token, platform: 'android'|'ios' }` in
`users/{uid}/private/push`. Tapping a notification opens its `data.link` (e.g. `/booking/<id>`) in the app.
The backend (`functions/push.js`) sends one FCM multicast that carries web, Android and APNs payloads.

**Not done / your decision:**
- Firebase Auth in the store apps: email/password works as on the web. Google/Apple sign-in popups don't work
  inside a WebView — if the app offers them, add `@capacitor-firebase/authentication`. **Apple requires "Sign in
  with Apple"** if any other third-party sign-in is offered in the iOS app.
- Card payments go through the Spot Slots checkout page; check with Spot Slots that it works inside a WebView
  (or open it with `@capacitor/browser`). Apple allows external payment for real-world services like salon
  bookings (guideline 3.1.3(e)/3.1.5), so no in-app purchase is needed.
- Deep links (opening primpy.app links in the app) need Android App Links (`/.well-known/assetlinks.json`) and
  iOS Universal Links (`/.well-known/apple-app-site-association` + Associated Domains) — not set up.
- Last-minute slot offers: `primpy_sendLastMinuteSlot` exists, but no venue dashboard button calls it yet.

## 5. Store listing checklist

**Both stores**
- [ ] App name "Primpy", subtitle / short description (≤30 / ≤80 chars), full description
- [ ] Icon 1024×1024 (iOS, `ios/App/App/Assets.xcassets/AppIcon.appiconset/`) and 512×512 (Play, `public/icons/icon-512.png`)
- [ ] Screenshots: iPhone 6.9" (1320×2868) and 6.5", iPad 13" if iPad is supported; Play phone screenshots
      (min 2) + **feature graphic 1024×500**
- [ ] Privacy policy URL (`https://primpy.app/privacy` or similar) and support URL / email
- [ ] Category: Lifestyle (or Health & Fitness); age rating questionnaire (4+/Everyone)
- [ ] **Account deletion**: both stores require in-app account deletion for apps with sign-up — check
      `/account/privacy` offers it
- [ ] A **test login** for review (Apple App Review and Google's pre-launch review both need one)
- [ ] Review notes: it's a booking marketplace; payments are for in-person services handled by Spot Slots

**Apple — App Privacy ("nutrition label")**: contact info (name, email, phone), identifiers (user ID, device push
token), usage data / diagnostics (PostHog analytics), purchases (booking history). Linked to the user; not used
for tracking (unless analytics settings change). Add a `PrivacyInfo.xcprivacy` manifest if any SDK requires it.
Also: Apple rejects apps that are "just a website" (guideline 4.2) — push reminders, offline bookings and the
native shell help; be ready to explain native value in review notes.

**Google Play — Data safety form**: same data types as above; data encrypted in transit; deletion request
supported. Target the current required API level (Capacitor 8 targets it by default). Content rating
questionnaire, target audience (18+ or 13+), ads declaration (no ads), government/financial declarations (no).
