// Google sign-in / sign-out button for the User tab.
//
// Mirrors the old Civic UserButton surface: when signed out, shows a
// "Sign in with Google" button; when signed in, shows avatar + name + a
// sign-out option.

import { useState } from "react";
import { LogOut, Loader2, User as UserIcon } from "lucide-react";
import { Button } from "../ui/button";
import { useGoogleAuth } from "../../hooks/google-auth-context";

export function UserButton() {
  const { user, loading, error, signIn, signOut } = useGoogleAuth();
  const [busy, setBusy] = useState(false);

  async function handleSignIn() {
    setBusy(true);
    try {
      await signIn();
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    try {
      await signOut();
    } finally {
      setBusy(false);
    }
  }

  if (loading && !user) {
    return (
      <div className="flex items-center justify-center py-2">
        <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex flex-col items-center gap-2">
        <Button
          onClick={handleSignIn}
          disabled={busy}
          className="h-8 bg-white hover:bg-gray-50 text-gray-700 border border-gray-300 text-xs flex items-center gap-2 px-4"
        >
          {busy ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <GoogleIcon className="w-3 h-3" />
          )}
          Sign in with Google
        </Button>
        {error && (
          <p className="text-[10px] text-red-600 max-w-[240px] text-center">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-2 mb-2">
      <div className="relative">
        {user.picture ? (
          <img
            src={user.picture}
            alt={user.name ?? user.email ?? "User"}
            className="w-12 h-12 rounded-full border-2 border-emerald-200"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center">
            <UserIcon className="w-6 h-6 text-muted-foreground" />
          </div>
        )}
      </div>
      <Button
        onClick={handleSignOut}
        disabled={busy}
        variant="outline"
        size="sm"
        className="h-6 text-[10px] flex items-center gap-1"
      >
        {busy ? (
          <Loader2 className="w-2.5 h-2.5 animate-spin" />
        ) : (
          <LogOut className="w-2.5 h-2.5" />
        )}
        Sign out
      </Button>
      {error && (
        <p className="text-[10px] text-red-600 max-w-[240px] text-center">
          {error}
        </p>
      )}
    </div>
  );
}

// Multi-color Google G logo as an inline SVG so we don't need to load an image.
function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className={className}
      aria-hidden="true"
    >
      <path
        fill="#FFC107"
        d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z"
      />
      <path
        fill="#FF3D00"
        d="M6.306 14.691l6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z"
      />
    </svg>
  );
}
