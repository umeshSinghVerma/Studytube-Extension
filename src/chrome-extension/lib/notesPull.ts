// Sign-in restore: fetch a user's notes from the active backend and merge
// them into `chrome.storage.local.userData` without clobbering anything the
// user may have captured locally while offline / signed out.
//
// Called from the popup's auth context as soon as a signed-in user is
// detected whose email differs from the last-pulled email. The autosync
// path then naturally re-uploads anything that was local-only, so after
// the first sign-in on a new device the two sides converge.

import { pullNotes } from "./dbBackend";
import type { RawNote, RawUserData, RawVideoEntry } from "./notesData";

/** chrome.storage.local key tracking the email of the last successful pull. */
const LAST_PULLED_KEY = "studytube:lastPulledEmail";

/** Dedup key for a note inside one video. */
function noteKey(n: RawNote): string {
  // `timestamp` is seconds (float). Round to centiseconds so insignificant
  // float drift doesn't look like a different note.
  const ts = Math.round(n.timestamp * 100) / 100;
  return `${ts}|${(n.imgText ?? "").trim()}`;
}

/** Merge one remote video entry into one local entry (or create it). */
function mergeVideoEntry(
  local: RawVideoEntry | undefined,
  remote: RawVideoEntry
): RawVideoEntry {
  if (!local) return remote;
  // Union the notes by (timestamp + description). Local wins on ties
  // because local captures include edits the user may not have synced yet.
  const seen = new Map<string, RawNote>();
  for (const n of remote.data) seen.set(noteKey(n), n);
  for (const n of local.data) seen.set(noteKey(n), n);
  const data = Array.from(seen.values()).sort(
    (a, b) => a.timestamp - b.timestamp
  );
  return {
    // Prefer local metadata (user may have edited it, remote is stale).
    heading: local.heading || remote.heading,
    channelName: local.channelName || remote.channelName,
    videoDuration: local.videoDuration || remote.videoDuration,
    data,
    // Newer `updatedAt` wins so subsequent sync-direction decisions work.
    updatedAt: newerIso(local.updatedAt, remote.updatedAt),
  };
}

function newerIso(a: string | undefined, b: string | undefined): string {
  const av = a ? Date.parse(a.replace(/"/g, "")) : 0;
  const bv = b ? Date.parse(b.replace(/"/g, "")) : 0;
  return av >= bv ? (a ?? JSON.stringify(new Date())) : b!;
}

/** Full merge: take union of videoIds, merge notes per-video. */
export function mergeUserData(
  local: RawUserData,
  remote: RawUserData
): RawUserData {
  const out: RawUserData = { ...local };
  for (const [videoId, remoteEntry] of Object.entries(remote)) {
    out[videoId] = mergeVideoEntry(local[videoId], remoteEntry);
  }
  return out;
}

export interface PullResult {
  pulled: boolean;
  reason: string;
  videosAdded: number;
  notesAdded: number;
}

/**
 * Pull remote notes for `email` and merge into chrome.storage.local.userData.
 * Skips the network round-trip if we've already pulled for this exact email
 * since the last sign-out — unless `force: true` is passed.
 */
export async function pullAndMergeForSignIn(
  email: string,
  opts: { force?: boolean } = {}
): Promise<PullResult> {
  // Cheap short-circuit: if we already pulled for this email, skip.
  if (!opts.force) {
    const flag = await chrome.storage.local.get(LAST_PULLED_KEY);
    if (flag[LAST_PULLED_KEY] === email) {
      return {
        pulled: false,
        reason: "already pulled for this email in a prior session",
        videosAdded: 0,
        notesAdded: 0,
      };
    }
  }

  console.info("[notesPull] pulling remote notes for", email);
  const remote = await pullNotes(email);
  const stored = await chrome.storage.local.get("userData");
  const local = (stored.userData as RawUserData | undefined) ?? {};

  const merged = mergeUserData(local, remote);

  // Count what the pull actually added, for user-facing status.
  let videosAdded = 0;
  let notesAdded = 0;
  for (const [videoId, remoteEntry] of Object.entries(remote)) {
    const wasPresent = Boolean(local[videoId]);
    if (!wasPresent) videosAdded += 1;
    const localNotes = local[videoId]?.data ?? [];
    const localKeys = new Set(localNotes.map(noteKey));
    for (const n of remoteEntry.data) {
      if (!localKeys.has(noteKey(n))) notesAdded += 1;
    }
  }

  await chrome.storage.local.set({
    userData: merged,
    [LAST_PULLED_KEY]: email,
  });
  console.info(
    `[notesPull] merge complete · +${videosAdded} videos · +${notesAdded} notes`
  );

  return {
    pulled: true,
    reason: "pulled fresh from remote",
    videosAdded,
    notesAdded,
  };
}

/** Clear the "last pulled" flag so the next sign-in forces a fresh pull. */
export async function clearLastPulledEmail(): Promise<void> {
  await chrome.storage.local.remove(LAST_PULLED_KEY);
}
