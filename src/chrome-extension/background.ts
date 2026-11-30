// StudyTube background service worker (MV3).
//
// Responsibilities:
//   1. Run the Google OAuth flow for sign-in (popup can't — it dies when
//      the OAuth window steals focus; see src/chrome-extension/firebase/
//      googleAuth.ts for the full explanation).
//   2. Auto-sync notes + screenshots to Firestore the moment they're
//      captured, with a resilient retry queue so offline / transient
//      failures don't drop data (see ./lib/autoSync.ts).

import { installAutoSync } from "./lib/autoSync";
import { fetchTranscript } from "./lib/transcript";

// Google OAuth 2.0 Web client ID. CLIENT IDs ARE PUBLIC by the OAuth
// spec (only `client_secret` is secret). We use the authorization-code
// + PKCE flow which has NO client_secret, so publishing this value is
// expected and safe.
//
// Fork note: if you point the extension at your own Firebase project,
// create a "Web application" OAuth client under Google Cloud Console →
// APIs & Services → Credentials, and either override via a local
// `.env` with `VITE_GOOGLE_OAUTH_CLIENT_ID=…` before `npm run build`,
// or replace the fallback below with your own client ID.
const GOOGLE_WEB_CLIENT_ID =
  (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_GOOGLE_OAUTH_CLIENT_ID ||
  "322003246558-0bq0ktp0u4m5l9nvdajfvuav5fu5f9r0.apps.googleusercontent.com";
const SCOPES = ["openid", "profile", "email"];

interface GoogleOAuthTokens {
  idToken: string;
  accessToken: string | null;
  timestamp: number;
}

// Chrome's `chrome.identity.launchWebAuthFlow` only permits ONE in-flight
// OAuth flow per extension. If the popup is reopened mid-flow (common,
// because the popup auto-closes when Chrome steals focus for the OAuth
// window), the user sees "Sign in" again and often re-clicks — which
// starts a SECOND launchWebAuthFlow and Chrome refuses with:
//   "Only one web auth flow is allowed at a time."
//
// Fix: dedupe at the service-worker level by holding onto the in-flight
// Promise and returning it if a second request arrives.
let oauthInFlight: Promise<GoogleOAuthTokens> | null = null;

async function runGoogleOAuth(): Promise<GoogleOAuthTokens> {
  if (oauthInFlight) {
    console.info("[bg] OAuth already in-flight — reusing existing promise");
    return oauthInFlight;
  }

  oauthInFlight = (async () => {
    const nonce = crypto.randomUUID();
    const state = crypto.randomUUID();
    const redirectUri = chrome.identity.getRedirectURL();

    const authUrl =
      "https://accounts.google.com/o/oauth2/v2/auth?" +
      new URLSearchParams({
        client_id: GOOGLE_WEB_CLIENT_ID,
        response_type: "id_token token",
        redirect_uri: redirectUri,
        scope: SCOPES.join(" "),
        nonce,
        state,
        prompt: "select_account",
      }).toString();

    const responseUrl = await new Promise<string>((resolve, reject) => {
      chrome.identity.launchWebAuthFlow(
        { url: authUrl, interactive: true },
        (url) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (!url) {
            reject(new Error("No response URL from Google sign-in"));
          } else {
            resolve(url);
          }
        }
      );
    });

    const fragment = new URL(responseUrl).hash.replace(/^#/, "");
    const params = new URLSearchParams(fragment);
    const idToken = params.get("id_token");
    const accessToken = params.get("access_token");
    const returnedState = params.get("state");

    if (!idToken) throw new Error("No id_token returned from Google");
    if (returnedState !== state) {
      throw new Error("OAuth state mismatch — possible CSRF, aborting");
    }

    return { idToken, accessToken, timestamp: Date.now() };
  })();

  try {
    return await oauthInFlight;
  } finally {
    // Clear so the NEXT sign-in attempt (after this one settles) starts
    // a fresh flow. Must happen whether we resolved or rejected.
    oauthInFlight = null;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "GOOGLE_SIGN_IN_START") {
    (async () => {
      try {
        console.info("[bg] starting Google OAuth flow");
        const tokens = await runGoogleOAuth();
        console.info(
          "[bg] OAuth completed, storing tokens in chrome.storage.session"
        );
        await chrome.storage.session.set({ pendingGoogleSignIn: tokens });
        sendResponse({ ok: true, tokens });
      } catch (err) {
        console.error("[bg] Google OAuth failed:", err);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  // The website-bridge content script (website-bridge.ts) forwards
  // transcript requests from the StudyTube web app here. YouTube blocks
  // Vercel datacenter IPs → the website can't fetch transcripts itself
  // → it asks us, and we fetch from the user's residential IP which
  // YouTube doesn't block.
  if (message && message.type === "FETCH_TRANSCRIPT" && message.videoId) {
    (async () => {
      try {
        console.info(
          `[bg] fetching transcript for ${message.videoId} (on behalf of website)`
        );
        const segments = await fetchTranscript(message.videoId);
        sendResponse({ ok: true, segments });
      } catch (err) {
        console.error("[bg] FETCH_TRANSCRIPT failed:", err);
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  return false;
});

// Start the autosync pipeline. This is idempotent — safe for the SW to
// restart (e.g. after Chrome evicts the worker for idleness) and have
// this run again.
installAutoSync();

// ---------------------------------------------------------------------------
// Auto re-inject the content script into open YouTube tabs on install/update
// ---------------------------------------------------------------------------
// When the user reloads the extension in chrome://extensions, any YouTube
// tab already open keeps a stale content script whose chrome.* bridge is
// now severed. That stale script prints the "[StudyTube] extension context
// invalidated" warning and tears itself down, but the tab is left without
// a working screenshot button until the user hits F5. We re-inject the
// fresh bundle here so the UX is seamless — no manual refresh needed.
chrome.runtime.onInstalled.addListener(async (details) => {
  console.info(`[bg] onInstalled fired (reason=${details.reason})`);
  try {
    const tabs = await chrome.tabs.query({ url: "*://www.youtube.com/*" });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        });
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ["contentcss.css"],
        });
        console.info(`[bg] re-injected content script into tab ${tab.id}`);
      } catch (err) {
        // Normal for tabs that aren't a real YouTube document (e.g. error
        // pages, prerender). Not worth surfacing.
        console.info(`[bg] skipped tab ${tab.id}:`, err);
      }
    }
  } catch (err) {
    console.warn("[bg] onInstalled re-inject sweep failed:", err);
  }
});

console.info("[bg] background service worker ready");
