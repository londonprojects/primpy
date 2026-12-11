import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor wrapper for the App Store / Google Play builds (agent APP). See docs/MOBILE_APPS.md.
 * The apps ship the built web app (dist/) on-device; Firestore, Auth and Functions are reached over the network
 * exactly as on the web. `npm run cap:sync` after every web build.
 *
 * appId is a PLACEHOLDER: pick the final bundle id before the first store upload — it can never change afterwards,
 * and it must match the Android/iOS apps registered in Firebase (google-services.json / GoogleService-Info.plist).
 */
const config: CapacitorConfig = {
  appId: 'com.primpy.app',
  appName: 'Primpy',
  webDir: 'dist',
  android: {
    // Firebase Auth popups/redirects and Spot Slots checkout open from https pages.
    allowMixedContent: false,
  },
  plugins: {
    PushNotifications: {
      // iOS: show booking reminders even while the app is open.
      presentationOptions: ['badge', 'sound', 'alert'],
    },
  },
};

export default config;
