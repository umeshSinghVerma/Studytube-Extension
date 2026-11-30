// Website ↔ Extension bridge (content script).
//
// Problem this solves: YouTube actively blocks requests from datacenter
// IPs (Vercel, AWS Lambda, Cloudflare Workers, etc.). The StudyTube web
// app's `/api/transcript` route runs on Vercel → YouTube returns empty
// captions → user sees "No transcript available".
//
// The extension doesn't have this problem because it runs on the user's
// own machine with a residential IP. So when the user has the extension
// installed, we bridge the web app's transcript request into the
//10|// extension and let it do the fetch.
//
// Architecture (no extension-ID coupling required on the web side):
//
//   [website JS]                 [this content script]            [background SW]
//        │                                │                              │
//        │ window.postMessage             │                              │
//        │   type: STUDYTUBE_TX_REQUEST   │                              │
//        ├───────────────────────────────▶│                              │
//        │                                │ chrome.runtime.sendMessage   │
//        │                                │   type: FETCH_TRANSCRIPT     │
//        │                                ├─────────────────────────────▶│
//        │                                │                              │ fetchTranscript(videoId)
//        │                                │                              │ (residential IP → works)
//        │                                │                              │
//        │                                │          { ok, segments }    │
//        │                                │◀─────────────────────────────┤
//        │ window.postMessage             │                              │
//        │   type: STUDYTUBE_TX_RESPONSE  │                              │
//        │◀───────────────────────────────┤                              │
//
// We also post STUDYTUBE_EXTENSION_READY on load so the web page can
// detect bridge availability synchronously without having to ping first.

interface TranscriptRequest {
  type: "STUDYTUBE_TX_REQUEST";
  requestId: string;
  videoId: string;
}

interface TranscriptResponse {
  type: "STUDYTUBE_TX_RESPONSE";
  requestId: string;
  ok: boolean;
  segments?: Array<{ text: string; start: number; duration: number }>;
  error?: string;
}

interface ExtensionReady {
  type: "STUDYTUBE_EXTENSION_READY";
  version: string;
}

// Announce presence to the page. The web app uses this to decide whether
// to even attempt the bridge fallback.
const readyMessage: ExtensionReady = {
  type: "STUDYTUBE_EXTENSION_READY",
  version: chrome.runtime.getManifest().version,
};
window.postMessage(readyMessage, "*");

// Re-announce on a short delay too — some web apps aren't listening on
// first paint, this gives them a second chance.
setTimeout(() => window.postMessage(readyMessage, "*"), 500);

window.addEventListener("message", (event: MessageEvent) => {
  // SECURITY: only trust messages from our own window — never other
  // origins, and never messages we posted ourselves.
  if (event.source !== window) return;

  const data = event.data as Partial<TranscriptRequest> | undefined;
  if (!data || data.type !== "STUDYTUBE_TX_REQUEST") return;
  if (!data.requestId || !data.videoId) return;

  const { requestId, videoId } = data as TranscriptRequest;
  console.info(
    `[studytube-bridge] forwarding transcript request for ${videoId} (${requestId})`
  );

  chrome.runtime.sendMessage(
    { type: "FETCH_TRANSCRIPT", videoId },
    (reply: { ok: boolean; segments?: unknown; error?: string } | undefined) => {
      const lastErr = chrome.runtime.lastError;
      const response: TranscriptResponse = {
        type: "STUDYTUBE_TX_RESPONSE",
        requestId,
        ok: Boolean(reply?.ok),
        segments: reply?.segments as TranscriptResponse["segments"],
        error: lastErr?.message || reply?.error,
      };
      window.postMessage(response, "*");
    }
  );
});
