// Google Sign-in for the StudyTube Chrome extension.
//
// This replaces the previous Civic Auth flow. We use Google's standard
// OAuth 2.0 implicit flow via `chrome.identity.launchWebAuthFlow`, then
// hand the resulting ID token to Firebase Auth via `signInWithCredential`.
// The result: every signed-in user becomes a proper Firebase User (with
// their real Google identity, avatar, email) so Firestore and other
// Firebase products get a stable, non-anonymous UID.
//
// Why this flow and not `chrome.identity.getAuthToken`:
//   - `getAuthToken` requires a Chrome-extension-type OAuth client ID
//     registered against this extension's unpacked ID, which becomes
//     brittle during development as the ID can change.
//   - `launchWebAuthFlow` uses a normal Google Web OAuth client (the same
//     one Firebase Auth auto-creates when you enable the Google provider)
//     and just needs the extension's chromiumapp.org redirect URI added
//     to the client's "Authorized redirect URIs" list.
//
// SETUP: one-time configuration in Google Cloud Console
//   1. Open:
//      https://console.cloud.google.com/apis/credentials?project=study-kit-8184c
//   2. Edit the Web OAuth client auto-created by Firebase.
//   3. Add this URI to "Authorized redirect URIs":
//        https://<your-extension-id>.chromiumapp.org/
//   4. Paste the client ID below in GOOGLE_WEB_CLIENT_ID.

import {
  GoogleAuthProvider,
  signInWithCredential,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  type User,
} from "firebase/auth";
// Route through the shared Auth singleton in `./auth.ts` so persistence
// (IndexedDB) is set up BEFORE any sign-in call. Without this, sign-in
// state is lost whenever the extension popup closes.
import { getAuthService, authReady } from "./auth";

// The Google OAuth Web Client ID auto-created by Firebase for this project.
// From Google Cloud Console → APIs & Services → Credentials for study-kit-8184c.
export const GOOGLE_WEB_CLIENT_ID =
  "322003246558-0bq0ktp0u4m5l9nvdajfvuav5fu5f9r0.apps.googleusercontent.com";

// Scopes are now configured in background.js where the actual OAuth
// flow runs. Kept here for reference only.
// const SCOPES = ["openid", "profile", "email"];

/**
 * The extension's OAuth redirect URI. Must be added to the Google OAuth
 * Web Client's "Authorized redirect URIs" list before sign-in will work.
 */
export function getRedirectUri(): string {
  return `https://${chrome.runtime.id}.chromiumapp.org/`;
}

/**
 * Launch the Google sign-in flow.
 *
 * Important: the actual OAuth window is opened by the BACKGROUND service
 * worker (see `background.js`), because a Chrome extension popup is
 * destroyed the moment the OAuth window takes focus — which means a
 * popup-initiated `launchWebAuthFlow` can never complete.
 *
 * Flow:
 *   1. Popup asks background to start OAuth (chrome.runtime.sendMessage).
 *   2. Background runs launchWebAuthFlow (survives popup teardown),
 *      and parks the resulting tokens in `chrome.storage.session`.
 *   3. If the popup is still alive when background responds, we finish
 *      the Firebase sign-in inline here.
 *   4. If the popup died in the meantime (common!), the next popup open
 *      picks up the parked tokens via `consumePendingGoogleSignIn()`
 *      (called from the auth context's useEffect).
 *
 * Throws if the user cancels, denies, or the background reports an error.
 */
export async function signInWithGoogle(): Promise<User | null> {
  if (GOOGLE_WEB_CLIENT_ID.startsWith("REPLACE_ME")) {
    throw new Error(
      "[googleAuth] GOOGLE_WEB_CLIENT_ID is not configured. " +
        "See the setup instructions at the top of googleAuth.ts."
    );
  }

  console.info("[googleAuth] asking background to run Google OAuth");
  // sendMessage returns a Promise in MV3. If the popup dies before the
  // background's sendResponse fires, this promise simply never settles —
  // and that's fine, because the background has still written tokens to
  // chrome.storage.session for the next popup open to consume.
  let response: { ok: boolean; error?: string } | undefined;
  try {
    response = await chrome.runtime.sendMessage({
      type: "GOOGLE_SIGN_IN_START",
    });
  } catch (err) {
    // "The message port closed before a response was received" is the
    // expected error when the popup survives the first paint of the
    // OAuth window but is then torn down. The OAuth still completes
    // in the background; next popup open will pick it up.
    console.info(
      "[googleAuth] popup disconnected before OAuth finished; " +
        "tokens will be picked up on next popup open.",
      err
    );
    return null;
  }

  if (!response?.ok) {
    const raw = response?.error || "[googleAuth] background reported OAuth failure";
    // Chrome throws "Only one web auth flow is allowed at a time." when a
    // previous OAuth window is still open (user closed the popup mid-flow,
    // or double-clicked sign-in). The service worker now dedupes new clicks,
    // but if the stale flow is from a PREVIOUS session the only recovery is
    // to close the orphaned Google tab. Translate the error into actionable
    // guidance.
    if (/only one web auth flow/i.test(raw)) {
      throw new Error(
        "A previous sign-in attempt is still open. Close any Google " +
          "sign-in tab/window, wait a few seconds, then try again."
      );
    }
    throw new Error(raw);
  }

  // Background succeeded AND popup is still alive. Finish Firebase
  // sign-in now so the UI updates immediately without a popup reopen.
  return await consumePendingGoogleSignIn();
}

/**
 * Pick up any OAuth tokens the background service worker stored in
 * `chrome.storage.session` and complete the Firebase sign-in.
 *
 * Call this on every popup mount, from the auth context's useEffect,
 * so that an OAuth flow started in a previous (now-dead) popup instance
 * still results in a signed-in Firebase user as soon as the popup
 * reopens.
 *
 * Returns the newly signed-in Firebase user, or `null` if there was
 * nothing pending (which is the common case — no-op on cold start).
 */
export async function consumePendingGoogleSignIn(): Promise<User | null> {
  const stored = await chrome.storage.session.get("pendingGoogleSignIn");
  const pending = stored.pendingGoogleSignIn as
    | { idToken: string; accessToken: string | null; timestamp: number }
    | undefined;
  if (!pending?.idToken) return null;

  // Consume-and-clear so we don't re-run sign-in on every popup open.
  await chrome.storage.session.remove("pendingGoogleSignIn");
  console.info("[googleAuth] consuming pending OAuth tokens from background");

  // `authReady()` guarantees IndexedDB persistence is pinned BEFORE we
  // write the session — otherwise the session won't survive popup close.
  const auth = await authReady();
  const credential = GoogleAuthProvider.credential(
    pending.idToken,
    pending.accessToken ?? undefined
  );
  try {
    const result = await signInWithCredential(auth, credential);
    console.info(
      "[googleAuth] signInWithCredential OK — user:",
      result.user.uid,
      result.user.email,
      "isAnonymous:",
      result.user.isAnonymous
    );
    return result.user;
  } catch (err) {
    console.error("[googleAuth] signInWithCredential FAILED:", err);
    throw err;
  }
}

/**
 * Sign out of Firebase AND clear any cached Google OAuth token in Chrome.
 */
export async function signOutGoogle(): Promise<void> {
  const auth = getAuthService();
  await firebaseSignOut(auth);
  // Best-effort: clear Chrome's cached auth tokens. Only works if we have
  // a Chrome-extension-type OAuth client registered; harmless if we don't.
  try {
    if (chrome.identity?.clearAllCachedAuthTokens) {
      await new Promise<void>((resolve) =>
        chrome.identity.clearAllCachedAuthTokens(() => resolve())
      );
    }
  } catch {
    /* ignore — not a critical failure */
  }
}

/**
 * Subscribe to Firebase Auth state changes. Returns an unsubscribe fn.
 * Mirrors the shape of the Civic auth context so it's a drop-in swap.
 */
export function subscribeToGoogleAuth(
  cb: (user: User | null) => void
): () => void {
  const auth = getAuthService();
  return onAuthStateChanged(auth, cb);
}

/**
 * Get the current Firebase user, if any.
 * Note: this is a SYNCHRONOUS peek — if you need the restored session,
 * `await authReady()` first (see google-auth-context.tsx).
 */
export function getCurrentGoogleUser(): User | null {
  return getAuthService().currentUser;
}

// Re-export so the React context can await persistence restore.
export { authReady };
