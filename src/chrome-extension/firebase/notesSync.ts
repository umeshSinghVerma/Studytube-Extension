// Firestore sync target for the extension.
// Replaces the old Supabase pipeline: the extension still stores primary data
// in chrome.storage.local, and "Sync Notes" pushes that data up to Firestore
// so the Studytube website can read it on /dashboard/learn.
//
// Schema (flat collections, shared 1:1 with the Android app):
//   /notes/{sharedNoteId}  : { id, user_id, videoId, timestamp,
//                              timestampSeconds, image, description,
//                              createdAt }
//   /videos/{sharedVideoId}: { id, user_id, title, channel, duration, url,
//                              thumbnail, notesCount }
//
// Doc IDs follow the SAME scheme Android uses (see
// `FirestoreSync.sharedDocId` on the Android side):
//
//     sharedVideoId = "${safeEmail}__${videoId}"
//     sharedNoteId  = "${safeEmail}__${videoId}_${floor(timestampSeconds)}"
//
// This gives us:
//   - **Deterministic** writes: the same (email, video, second) always
//     lands on the same doc, so re-syncing across surfaces merges
//     instead of duplicating.
//   - **Shared with Android**: a capture made on the phone at 02:35
//     writes to the same doc as an extension capture at 02:35.
//   - **Human readable** in the Firebase console — no SHA-256 hashes,
//     you can tell which user/video/offset a doc represents at a glance.
//
// `user_id` == the signed-in user's Google email (what the website queries
// by). Reads still filter by `where("user_id", "==", email)` so each user
// only sees their own docs.
import {
  getFirestore,
  doc,
  writeBatch,
  collection,
  query,
  where,
  getDocs,
  type Firestore,
} from "firebase/firestore";
import { deleteDoc } from "firebase/firestore";
import { firebaseApp } from "./config";
import { sharedVideoId } from "../lib/notesData";
import type { RawNote, RawUserData, RawVideoEntry } from "../lib/notesData";

let _db: Firestore | null = null;
function getDb(): Firestore {
  if (_db) return _db;
  _db = getFirestore(firebaseApp);
  return _db;
}

// Firestore caps a batch at 500 operations. With N videos + M notes we chunk.
const BATCH_LIMIT = 450;

export interface SyncableVideo {
  id: string;
  user_id: string;
  [key: string]: unknown;
}

export interface SyncableNote {
  id: string;
  user_id: string;
  videoId: string;
  [key: string]: unknown;
}

async function commitVideosInBatches(
  email: string,
  items: SyncableVideo[]
): Promise<void> {
  if (items.length === 0) return;
  const db = getDb();
  // Pre-compute IDs via the unified shared scheme so extension writes
  // land on the SAME doc as Android's `pushVideo`.
  const withIds = items.map((v) => ({ v, docId: sharedVideoId(email, v.id) }));
  for (let i = 0; i < withIds.length; i += BATCH_LIMIT) {
    const slice = withIds.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    for (const { v, docId } of slice) {
      const ref = doc(db, "videos", docId);
      // merge:true so partial updates don't blow away existing fields.
      batch.set(ref, v, { merge: true });
    }
    await batch.commit();
  }
}

async function commitNotesInBatches(items: SyncableNote[]): Promise<void> {
  if (items.length === 0) return;
  const db = getDb();
  for (let i = 0; i < items.length; i += BATCH_LIMIT) {
    const slice = items.slice(i, i + BATCH_LIMIT);
    const batch = writeBatch(db);
    for (const n of slice) {
      const ref = doc(db, "notes", n.id);
      batch.set(ref, n, { merge: true });
    }
    await batch.commit();
  }
}

/**
 * Sync the full set of videos + notes for one signed-in user.
 * Caller is responsible for stamping `user_id` on every item before calling.
 */
export async function syncToFirestore(params: {
  videos: SyncableVideo[];
  notes: SyncableNote[];
}): Promise<{ videosWritten: number; notesWritten: number }> {
  // Every video passed in must have the same user_id (we assume one signed-in
  // user per sync). Pick it off the first item.
  const email =
    (params.videos[0]?.user_id as string | undefined) ??
    (params.notes[0]?.user_id as string | undefined);
  if (!email) {
    throw new Error(
      "[notesSync] syncToFirestore called with no user_id — refusing"
    );
  }
  // One-shot cleanup of legacy doc IDs (the hex hashes the old
  // extension wrote before the shared Android format landed).
  // Deletes any /notes or /videos doc owned by this user whose ID
  // doesn't start with "{safeEmail}__" — i.e. anything not written
  // under the new unified scheme. Safe: all legitimate docs are
  // being re-written on this same sync pass with the new IDs, so
  // nothing is permanently lost.
  await cleanupLegacyDocs(email).catch((err) => {
    // Non-fatal — if the cleanup fails we still want the sync to
    // proceed. User can always delete the orphans manually from the
    // Firebase console.
    console.warn("[notesSync] legacy cleanup failed (continuing):", err);
  });
  await commitVideosInBatches(email, params.videos);
  await commitNotesInBatches(params.notes);
  return {
    videosWritten: params.videos.length,
    notesWritten: params.notes.length,
  };
}

/**
 * Delete every `/notes` and `/videos` doc owned by [email] whose doc
 * ID doesn't match the unified `${safeEmail}__…` prefix. Converges
 * everyone onto the new scheme on their next sync.
 */
async function cleanupLegacyDocs(email: string): Promise<void> {
  const db = getDb();
  const prefix = `${email.replace(/\//g, "_").replace(/\./g, "_")}__`;
  for (const coll of ["notes", "videos"] as const) {
    const snap = await getDocs(
      query(collection(db, coll), where("user_id", "==", email)),
    );
    const stale = snap.docs.filter((d) => !d.id.startsWith(prefix));
    if (stale.length === 0) continue;
    // deleteDoc isn't batchable directly, but these small sets
    // (<100 per user typically) finish in a few seconds serially.
    await Promise.all(stale.map((d) => deleteDoc(d.ref)));
    console.info(
      `[notesSync] cleaned up ${stale.length} legacy /${coll} doc(s) for ${email}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Pull path — used on sign-in to restore a user's notes on a fresh device
// or after clearing local state.
// ---------------------------------------------------------------------------

interface RemoteVideoDoc {
  id: string;
  user_id: string;
  title?: string;
  channel?: string;
  duration?: string;
}

interface RemoteNoteDoc {
  id: string;
  user_id: string;
  videoId: string;
  timestamp?: string;
  timestampSeconds?: number;
  image?: string;
  description?: string;
  createdAt?: string;
}

/**
 * Fetch every note + video for one user and rebuild the `RawUserData`
 * shape the extension stores in `chrome.storage.local`. Safe to call
 * repeatedly — the caller is responsible for merging into local state.
 */
export async function pullFromFirestore(
  email: string
): Promise<RawUserData> {
  const db = getDb();

  // Fire both reads in parallel.
  const [videosSnap, notesSnap] = await Promise.all([
    getDocs(
      query(collection(db, "videos"), where("user_id", "==", email))
    ),
    getDocs(
      query(collection(db, "notes"), where("user_id", "==", email))
    ),
  ]);

  // Group notes by videoId so we can attach them to the matching video.
  const notesByVideo = new Map<string, RawNote[]>();
  for (const d of notesSnap.docs) {
    const data = d.data() as RemoteNoteDoc;
    const videoId = data.videoId;
    if (!videoId) continue;
    const list = notesByVideo.get(videoId) ?? [];
    list.push({
      imgUrl: data.image ?? "",
      imgText: data.description ?? "",
      timestamp: Number(data.timestampSeconds ?? 0),
      ytLink: `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(
        Number(data.timestampSeconds ?? 0)
      )}s`,
    });
    notesByVideo.set(videoId, list);
  }

  // Sort each video's notes by timestamp (matches what content.js produces).
  for (const list of notesByVideo.values()) {
    list.sort((a, b) => a.timestamp - b.timestamp);
  }

  // Build the per-video dictionary. Start from the videos collection so we
  // get the metadata (heading/channel/duration); fall back to a synthetic
  // entry for any notes that reference a video we have no metadata row for
  // (shouldn't happen under normal autosync, but be defensive).
  const out: RawUserData = {};
  for (const d of videosSnap.docs) {
    const data = d.data() as RemoteVideoDoc;
    const videoId = data.id;
    if (!videoId) continue;
    const notes = notesByVideo.get(videoId) ?? [];
    const updatedAt = JSON.stringify(new Date());
    const entry: RawVideoEntry = {
      heading: data.title ?? videoId,
      channelName: data.channel,
      videoDuration: data.duration,
      data: notes,
      updatedAt,
    };
    out[videoId] = entry;
    notesByVideo.delete(videoId);
  }
  // Orphan notes (no matching video doc) — synthesize a placeholder.
  for (const [videoId, notes] of notesByVideo) {
    out[videoId] = {
      heading: videoId,
      channelName: undefined,
      videoDuration: undefined,
      data: notes,
      updatedAt: JSON.stringify(new Date()),
    };
  }

  return out;
}
