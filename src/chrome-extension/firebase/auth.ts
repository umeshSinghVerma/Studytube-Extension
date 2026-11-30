// Anonymous Firebase authentication for the StudyTube Chrome extension.
//
// We use Firebase Anonymous Auth so every extension install gets a stable
// Firebase UID without making the user sign in with Google. The UID keys
// per-user documents in Firestore (for any future sync features) and
// satisfies Firestore security rules that expect `request.auth != null`.
//
// Note: this coexists with the extension's existing Civic Auth flow —
// Civic handles user identity for the StudyTube web app side; Firebase
// Anonymous Auth is just the identity used for Firebase backend calls.

import {
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
  setPersistence,
  indexedDBLocalPersistence,
  type Auth,
  type User,
} from "firebase/auth";
import { firebaseApp } from "./config";

let authInstance: Auth | null = null;
let persistencePromise: Promise<void> | null = null;

/**
 * Get the Firebase Auth instance, lazily pinning it to IndexedDB persistence.
 * This is CRITICAL in Chrome extensions: without an explicit call to
 * `setPersistence(indexedDBLocalPersistence)` Firebase may fall back to
 * in-memory persistence (losing the session every time the popup closes).
 * IndexedDB is scoped to the extension origin and survives popup close.
 */
export function getAuthService(): Auth {
  if (!authInstance) {
    authInstance = getAuth(firebaseApp);
    // Fire-and-forget: pin persistence as early as possible. Subsequent
    // sign-in calls `await authReady()` before touching state.
    persistencePromise = setPersistence(
      authInstance,
      indexedDBLocalPersistence
    ).catch((err) => {
      console.warn("[Firebase] failed to set IndexedDB persistence:", err);
    });
  }
  return authInstance;
}

/**
 * Resolves once:
 *   1. Persistence has been pinned to IndexedDB.
 *   2. Firebase has finished restoring any saved user from IndexedDB.
 * Use this to avoid the classic race where code reads `auth.currentUser`
 * before the SDK has rehydrated the persisted session.
 */
export async function authReady(): Promise<Auth> {
  const auth = getAuthService();
  if (persistencePromise) await persistencePromise;
  // `authStateReady()` is a built-in that resolves after restore.
  await auth.authStateReady();
  return auth;
}

/**
 * Ensure the user has SOME Firebase session — reuse an existing one
 * (Google OR anonymous) rather than overwriting it. Only falls back
 * to anonymous when the user has never signed in.
 *
 * This protects the Google sign-in flow: if the user signed in with
 * Google in a previous popup session, this returns that Google user
 * instead of silently blowing it away with a fresh anonymous session.
 */
export async function ensureAnonymousSignIn(): Promise<User> {
  const auth = await authReady();
  if (auth.currentUser) return auth.currentUser;

  // No cached session at all — create a fresh anonymous one so that
  // Firestore / AI Logic calls have at least an anonymous auth context.
  const cred = await signInAnonymously(auth);
  return cred.user;
}

/**
 * Subscribe to auth state changes. Returns an unsubscribe function.
 */
export function subscribeToAuth(cb: (user: User | null) => void): () => void {
  const auth = getAuthService();
  return onAuthStateChanged(auth, cb);
}
