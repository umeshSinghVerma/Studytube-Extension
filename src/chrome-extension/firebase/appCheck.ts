// Firebase App Check initialization for the StudyTube Chrome extension.
//
// ---------------------------------------------------------------------------
// Why this file is written the way it is (read this before changing it):
// ---------------------------------------------------------------------------
//
// App Check protects Firebase AI Logic, Firestore, and Auth from unauthorized
// callers. In production you'd use `ReCaptchaEnterpriseProvider`, which loads
// Google's reCAPTCHA Enterprise script and runs a browser challenge. That
// does not work inside a Chrome extension (MV3) for TWO reasons:
//
//   1. MV3 extension_pages CSP only permits `'self'` and `'wasm-unsafe-eval'`
//      in `script-src`. You literally cannot load
//      `https://www.google.com/recaptcha/enterprise.js` from a popup page.
//
//   2. Even if you could, the reCAPTCHA flow expects a long-lived web page
//      origin — not a popup that gets torn down and recreated every click.
//
// So for the hackathon submission we use Firebase's officially-supported
// debug token flow, but with a critical twist: we PIN the token to a known
// value instead of letting the SDK generate one.
//
// Why pinning matters:
//   - `FIREBASE_APPCHECK_DEBUG_TOKEN = true` => SDK generates a fresh UUID
//     and caches it in `sessionStorage`.
//   - In a Chrome extension popup, `sessionStorage` is wiped every time the
//     popup closes. So each popup reopen generates a NEW token that is NOT
//     in your Firebase project's debug token allowlist => 403 on every
//     App Check exchange => downstream Firebase calls (Auth included)
//     silently fail => Google Sign-in "works" but never persists.
//   - Setting `FIREBASE_APPCHECK_DEBUG_TOKEN = "<fixed-uuid>"` tells the SDK
//     "use exactly this token, don't generate". Register that same UUID
//     under Firebase console → App Check → Apps → Manage debug tokens, and
//     every popup reopen sends the same, allowlisted token.
//
// Also: we swap the provider to `CustomProvider` so the SDK never tries to
// inject the reCAPTCHA script at all. `CustomProvider.getToken` is never
// actually invoked while debug mode is on — the debug token is attached
// directly to outgoing Firebase calls.
//
// To rotate the debug token: generate a new UUID, update DEBUG_TOKEN below,
// register the new value in the Firebase console, remove the old one.
// ---------------------------------------------------------------------------

import {
  initializeAppCheck,
  CustomProvider,
  type AppCheck,
} from "firebase/app-check";
import { firebaseApp } from "./config";

// The debug token registered for this extension under
// Firebase console → App Check → Apps → Manage debug tokens → "local-dev".
// Pinned so it survives Chrome extension popup teardown.
//
// Public-fork note: this token is specific to the hackathon Firebase
// project (study-kit-8184c). If you fork and point the extension at
// your own Firebase project (via the config in ./config.ts), you MUST
// register your own debug token in the Firebase console and either:
//   (a) set `VITE_APPCHECK_DEBUG_TOKEN=<your-uuid>` in a local `.env`
//       file before `npm run build`, OR
//   (b) replace the hardcoded fallback below with your own UUID.
// Otherwise every Firebase call (Auth, Firestore, AI Logic) will
// return 403 — App Check will reject the baked-in token because
// it isn't registered under YOUR project.
const DEBUG_TOKEN =
  (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_APPCHECK_DEBUG_TOKEN || "ddcbb502-81ee-454a-9c10-434df767f28e";

let appCheckInstance: AppCheck | null = null;

/**
 * Initialize App Check for this extension context.
 * Safe to call multiple times — only the first call actually registers.
 * MUST run before any Firebase AI Logic, Firestore, or Auth call that is
 * subject to App Check enforcement in the Firebase console.
 */
export function initializeExtensionAppCheck(): AppCheck | null {
  if (appCheckInstance) return appCheckInstance;

  // Pin the debug token to a fixed, known value. Must be set BEFORE
  // `initializeAppCheck` runs. `self` works in both window and worker
  // contexts. The `any` cast is because the global augmentation type
  // varies by DOM lib version.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (self as any).FIREBASE_APPCHECK_DEBUG_TOKEN = DEBUG_TOKEN;

  try {
    appCheckInstance = initializeAppCheck(firebaseApp, {
      // CustomProvider's getToken is never invoked while debug mode is on,
      // but we still have to pass SOMETHING as the provider. Returning a
      // placeholder keeps the type-checker happy and doubles as a loud
      // error if debug mode ever gets accidentally disabled.
      provider: new CustomProvider({
        getToken: () =>
          Promise.reject(
            new Error(
              "[AppCheck] CustomProvider.getToken called — debug token mode " +
                "should prevent this. Did FIREBASE_APPCHECK_DEBUG_TOKEN get unset?"
            )
          ),
      }),
      isTokenAutoRefreshEnabled: true,
    });
    console.info(
      "[AppCheck] Initialized with pinned debug token:",
      DEBUG_TOKEN
    );
  } catch (err) {
    console.error("[AppCheck] Failed to initialize:", err);
  }
  return appCheckInstance;
}
