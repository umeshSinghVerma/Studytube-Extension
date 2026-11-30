// Google Auth React context — the drop-in replacement for CivicAuthContext.
//
// Exposes the same shape (`useGoogleAuth`, `useGoogleUser`) so swapping
// it into the popup is a one-line import change in most places.

import React, { createContext, useContext, useEffect, useState } from "react";
import type { User } from "firebase/auth";
import {
  signInWithGoogle,
  signOutGoogle,
  subscribeToGoogleAuth,
  getCurrentGoogleUser,
  authReady,
  consumePendingGoogleSignIn,
} from "../../firebase/googleAuth";
import {
  pullAndMergeForSignIn,
  clearLastPulledEmail,
} from "../../lib/notesPull";

// This matches the fields the rest of the popup already reads off the old
// Civic user object, so downstream components don't have to change.
export interface GoogleUser {
  uid: string;
  name?: string;
  email?: string;
  picture?: string;
  // Underlying Firebase User for anything exotic.
  raw: User;
}

interface GoogleAuthContextType {
  user: GoogleUser | null;
  loading: boolean;
  error: string | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

const GoogleAuthContext = createContext<GoogleAuthContextType | undefined>(
  undefined
);

function toGoogleUser(u: User | null): GoogleUser | null {
  if (!u) return null;
  return {
    uid: u.uid,
    name: u.displayName ?? undefined,
    email: u.email ?? undefined,
    picture: u.photoURL ?? undefined,
    raw: u,
  };
}

/**
 * Pull the user's notes from Firestore and merge into chrome.storage.local.
 *
 * Always force-pulls instead of consulting the `LAST_PULLED_KEY` gate —
 * other surfaces (Android app, website) are continuously writing to the
 * same user's docs, so a "pulled once, never again" cache would make
 * cross-device captures invisible until the user explicitly reinstalls.
 * The merge path is idempotent (dedup by timestamp + description), so
 * re-pulling is safe; only cost is one `getDocs` round-trip per popup
 * open, which is cheap.
 *
 * Errors are swallowed because a failed pull is no worse than the
 * current "nothing is loaded" behaviour — autosync will converge on
 * the next write.
 */
function maybePullNotesFor(email: string | null | undefined): void {
  if (!email) return;
  pullAndMergeForSignIn(email, { force: true })
    .then((r) => {
      if (r.pulled) {
        console.info(
          `[GoogleAuthCtx] restored notes for ${email}: ` +
            `+${r.videosAdded} videos, +${r.notesAdded} notes`
        );
      } else {
        console.info(`[GoogleAuthCtx] skipped restore — ${r.reason}`);
      }
    })
    .catch((err) => {
      console.warn("[GoogleAuthCtx] pullAndMergeForSignIn failed:", err);
    });
}

export const GoogleAuthProvider = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  // We intentionally DO NOT seed `user` from `getCurrentGoogleUser()` here —
  // on a fresh popup open Firebase hasn't restored IndexedDB yet, so that
  // value would be null and cause a "signed out → signed in" UI flicker.
  // Instead we show the loading state until `authReady()` resolves below.
  const [user, setUser] = useState<GoogleUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 1. Wait for Firebase to restore any persisted session (IndexedDB) on
  //    popup open. 2. Then subscribe to live auth state changes.
  // Doing (1) first is what fixes "sign-in doesn't persist across reopen".
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;

    (async () => {
      console.info("[GoogleAuthCtx] useEffect start — awaiting authReady()");
      // Pin persistence + wait for the SDK to rehydrate the saved session.
      await authReady();
      if (cancelled) return;

      // If the previous popup instance kicked off a Google OAuth flow
      // and died before it could finish, the background service worker
      // parked the tokens in chrome.storage.session. Drain them now so
      // the user comes back to a signed-in popup instead of the
      // "Sign in with Google" button.
      try {
        const picked = await consumePendingGoogleSignIn();
        if (picked) {
          console.info(
            "[GoogleAuthCtx] picked up pending OAuth from background:",
            picked.email
          );
        }
      } catch (err) {
        console.warn("[GoogleAuthCtx] failed to consume pending OAuth:", err);
      }
      if (cancelled) return;

      // Reflect the restored user immediately so there's no flicker.
      const restored = getCurrentGoogleUser();
      console.info(
        "[GoogleAuthCtx] authReady resolved — currentUser:",
        restored
          ? { uid: restored.uid, email: restored.email, isAnonymous: restored.isAnonymous }
          : null
      );
      if (restored && !restored.isAnonymous) {
        setUser(toGoogleUser(restored));
        // Fire-and-forget: if this device/profile has no local notes for
        // this user yet, pull them back from Firestore and merge in.
        maybePullNotesFor(restored.email);
      }
      setLoading(false);

      // Subscribe to subsequent changes (sign-in, sign-out, token refresh).
      unsubscribe = subscribeToGoogleAuth((fbUser) => {
        console.info(
          "[GoogleAuthCtx] onAuthStateChanged fired — user:",
          fbUser
            ? { uid: fbUser.uid, email: fbUser.email, isAnonymous: fbUser.isAnonymous }
            : null
        );
        // Treat anonymous users as "signed out" for UI purposes.
        if (fbUser && !fbUser.isAnonymous) {
          setUser(toGoogleUser(fbUser));
          // Different account? Fresh install? Either way, pull their
          // notes from Firestore and merge in.
          maybePullNotesFor(fbUser.email);
        } else {
          setUser(null);
          // Next sign-in should always re-pull.
          clearLastPulledEmail().catch(() => {});
        }
      });
    })();

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, []);

  const signIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
      // subscribeToGoogleAuth will update `user` automatically.
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const signOut = async () => {
    setLoading(true);
    setError(null);
    try {
      await signOutGoogle();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <GoogleAuthContext.Provider
      value={{ user, loading, error, signIn, signOut }}
    >
      {children}
    </GoogleAuthContext.Provider>
  );
};

export const useGoogleAuth = () => {
  const ctx = useContext(GoogleAuthContext);
  if (!ctx) {
    throw new Error("useGoogleAuth must be used inside GoogleAuthProvider");
  }
  return ctx;
};

/** Convenience: just the user object (mirrors the old useCivicUser shape). */
export const useGoogleUser = () => useGoogleAuth().user;
