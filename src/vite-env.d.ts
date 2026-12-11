/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN: string;
  readonly VITE_FIREBASE_PROJECT_ID: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID: string;
  readonly VITE_FIREBASE_APP_ID: string;
  readonly VITE_MAPTILER_KEY?: string;
  /** Web push (FCM) VAPID public key; push UI is hidden when unset. */
  readonly VITE_FIREBASE_VAPID_KEY?: string;
  readonly VITE_API_BASE_URL: string;
  /** Primpy's Spot Slots company ID (Model A). */
  readonly NEXT_PUBLIC_SPOTSLOTS_COMPANY_ID?: string;
  /** Alias for Primpy's Spot Slots company ID. */
  readonly VITE_SPOTSLOTS_COMPANY_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
