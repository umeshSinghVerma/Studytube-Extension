// Autosync — background service worker continuously pushes new notes to
// Firestore as the user takes them, with a resilient retry queue.
//
// Design:
//   - Content script captures a note → writes to chrome.storage.local
//     under `userData`.
//   - The background SW watches `chrome.storage.onChanged` and schedules
//     a sync run (debounced so a rapid-fire burst = one sync call).
//   - A sync run: normalize userData → stable-id + email-stamp each note
//     → compress screenshots (OffscreenCanvas) → batch write to Firestore
//     via existing `syncToFirestore`.
//   - If the sync fails (offline, quota, etc.) we store a `pending: true`
//     flag in chrome.storage.session plus the error, and register a
//     chrome.alarms alarm to retry in 30s / 2m / 10m / 1h (exp. backoff).
//   - Publicly, we expose a `syncStatus` snapshot in chrome.storage.session
//     so the popup can render a live indicator ("synced 3s ago", "retrying
//     in 2m", "offline — waiting", etc.).

import { getAuthService, authReady } from "../firebase/auth";
import { initializeExtensionAppCheck } from "../firebase/appCheck";
import { syncToFirestore } from "../firebase/notesSync";
import {
  normalizeUserData,
  sharedNoteId,
  type RawUserData,
} from "./notesData";
import {
  compressImageInWorker,
  dataUrlSize,
} from "./imageCompressSW";

/** chrome.storage.session key for the current autosync status snapshot. */
const SYNC_STATUS_KEY = "autosyncStatus";
/** chrome.alarms name used to schedule retry attempts. */
const RETRY_ALARM = "studytube-autosync-retry";

export type AutoSyncStatus =
  | { phase: "idle"; lastSyncedAt: number | null }
  | { phase: "syncing"; startedAt: number }
  | {
      phase: "synced";
      lastSyncedAt: number;
      videosWritten: number;
      notesWritten: number;
      bytesBefore: number;
      bytesAfter: number;
    }
  | {
      phase: "error";
      lastSyncedAt: number | null;
      failedAt: number;
      attempt: number;
      nextAttemptAt: number;
      message: string;
    };

// --- public API ---------------------------------------------------------

/**
 * Install the background autosync: listen for storage changes, plus the
 * retry alarm. Idempotent — safe to call on every SW start.
 */
export function installAutoSync(): void {
  // Ensure Firebase is wired up (lazy init of App Check + Auth singletons).
  initializeExtensionAppCheck();
  getAuthService();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (!changes.userData) return;
    scheduleSync("user notes changed");
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RETRY_ALARM) {
      scheduleSync("retry alarm fired");
    }
  });

  // Catch anything the SW missed while asleep.
  scheduleSync("background worker started");
}

/**
 * Debounced request to run a sync. Multiple calls inside `DEBOUNCE_MS`
 * coalesce into a single real sync, so a flurry of screenshot captures
 * doesn't produce dozens of parallel Firestore writes.
 */
const DEBOUNCE_MS = 1500;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSync(reason: string): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runSync(reason).catch((err) => {
      console.error("[autosync] runSync threw unexpectedly:", err);
    });
  }, DEBOUNCE_MS);
}

/**
 * Force an immediate sync (no debounce). Useful from the popup for
 * the "Sync now" affordance or a manual retry button.
 */
export async function runSyncNow(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  await runSync("manual trigger");
}

// --- core sync routine --------------------------------------------------

async function runSync(reason: string): Promise<void> {
  console.info("[autosync] runSync — reason:", reason);

  const auth = await authReady();
  const user = auth.currentUser;
  if (!user || user.isAnonymous || !user.email) {
    console.info("[autosync] no signed-in Google user, skipping");
    // Not a failure; don't clobber the last status.
    return;
  }
  const email = user.email;

  const stored = await chrome.storage.local.get("userData");
  const userData = (stored.userData as RawUserData | undefined) || {};
  const { videos, notes } = normalizeUserData(userData);

  if (videos.length === 0 && notes.length === 0) {
    console.info("[autosync] no data to sync");
    return;
  }

  await writeStatus({ phase: "syncing", startedAt: Date.now() });

  try {
    // Attach stable ids + user email + compressed images in parallel.
    let bytesBefore = 0;
    let bytesAfter = 0;
    const notesForUpload = await Promise.all(
      notes.map(async (n) => {
        const compressed = n.image
          ? await compressImageInWorker(n.image)
          : n.image;
        bytesBefore += dataUrlSize(n.image);
        bytesAfter += dataUrlSize(compressed);
        return {
          ...n,
          image: compressed,
          // Unified doc ID shared with Android — a capture at 02:35
          // writes to the same doc regardless of which surface made
          // it, so re-syncs merge instead of duplicating.
          id: sharedNoteId(email, n.videoId, n.timestampSeconds),
          user_id: email,
        };
      })
    );
    const videosForUpload = videos.map((v) => ({ ...v, user_id: email }));

    const { videosWritten, notesWritten } = await syncToFirestore({
      videos: videosForUpload,
      notes: notesForUpload,
    });

    console.info(
      `[autosync] synced ${videosWritten} videos + ${notesWritten} notes · ${Math.round(
        bytesBefore / 1024
      )}KB → ${Math.round(bytesAfter / 1024)}KB`
    );

    await writeStatus({
      phase: "synced",
      lastSyncedAt: Date.now(),
      videosWritten,
      notesWritten,
      bytesBefore,
      bytesAfter,
    });
    // Successful sync clears any pending retry.
    await chrome.alarms.clear(RETRY_ALARM);
    retryAttempt = 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[autosync] sync failed:", message);
    retryAttempt += 1;
    const nextDelayMs = retryDelayFor(retryAttempt);
    const previous = await readStatus();
    const lastSyncedAt =
      previous?.phase === "synced"
        ? previous.lastSyncedAt
        : previous && "lastSyncedAt" in previous
          ? previous.lastSyncedAt
          : null;
    const nextAttemptAt = Date.now() + nextDelayMs;
    await writeStatus({
      phase: "error",
      lastSyncedAt,
      failedAt: Date.now(),
      attempt: retryAttempt,
      nextAttemptAt,
      message,
    });
    // chrome.alarms.create takes DELAY in minutes (float allowed, min 0.5).
    chrome.alarms.create(RETRY_ALARM, {
      delayInMinutes: Math.max(0.5, nextDelayMs / 60_000),
    });
    console.info(
      `[autosync] will retry in ${Math.round(nextDelayMs / 1000)}s ` +
        `(attempt ${retryAttempt})`
    );
  }
}

// Exponential backoff schedule (ms). Capped so we don't drift to hours.
//   attempt 1 → 30s
//   attempt 2 → 2m
//   attempt 3 → 10m
//   attempt 4+ → 1h
let retryAttempt = 0;
function retryDelayFor(attempt: number): number {
  switch (attempt) {
    case 1:
      return 30_000;
    case 2:
      return 2 * 60_000;
    case 3:
      return 10 * 60_000;
    default:
      return 60 * 60_000;
  }
}

// --- status snapshot (surfaced to popup) --------------------------------

async function writeStatus(status: AutoSyncStatus): Promise<void> {
  await chrome.storage.session.set({ [SYNC_STATUS_KEY]: status });
}

async function readStatus(): Promise<AutoSyncStatus | null> {
  const r = await chrome.storage.session.get(SYNC_STATUS_KEY);
  return (r[SYNC_STATUS_KEY] as AutoSyncStatus | undefined) ?? null;
}

/**
 * Convenience for the popup to read the latest status synchronously
 * (well, via chrome.storage which is async but fast).
 */
export async function getAutoSyncStatus(): Promise<AutoSyncStatus> {
  const s = await readStatus();
  return s ?? { phase: "idle", lastSyncedAt: null };
}

/**
 * Subscribe to live autosync status changes. Returns an unsubscribe fn.
 * The popup uses this to render "syncing…", "synced 3s ago", etc.
 */
export function subscribeToAutoSyncStatus(
  cb: (status: AutoSyncStatus) => void
): () => void {
  const listener = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: string
  ) => {
    if (area !== "session") return;
    if (!changes[SYNC_STATUS_KEY]) return;
    cb(changes[SYNC_STATUS_KEY].newValue as AutoSyncStatus);
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
