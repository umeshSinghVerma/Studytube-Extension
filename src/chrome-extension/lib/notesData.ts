// Shared data model + transforms for extension notes.
//
// Same `userData` shape that content.js writes to chrome.storage.local,
// surfaced as typed Video + Note arrays that both the popup and the
// background service worker can consume. Keeping it in one place means
// autosync (background) and manual sync (popup) agree on the schema.

export interface RawNote {
  imgUrl: string;
  imgText?: string;
  timestamp: number; // seconds
  ytLink?: string;
}

export interface RawVideoEntry {
  heading: string;
  updatedAt: string;
  channelName?: string;
  videoDuration?: string;
  data: RawNote[];
}

export type RawUserData = Record<string, RawVideoEntry>;

export interface NormalizedVideo {
  id: string;
  title: string;
  channel: string | undefined;
  duration: string | undefined;
  url: string;
  thumbnail: string;
  notesCount: number;
}

export interface NormalizedNote {
  id: string;
  videoId: string;
  /** Formatted mm:ss or hh:mm:ss */
  timestamp: string;
  timestampSeconds: number;
  /** Data URL — `data:image/jpeg;base64,...` */
  image: string;
  description: string;
  createdAt: string;
}

function formatTimestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const hh = h > 0 ? `${h.toString().padStart(2, "0")}:` : "";
  const mm = m.toString().padStart(2, "0");
  const ss = s.toString().padStart(2, "0");
  return `${hh}${mm}:${ss}`;
}

/** Flatten the per-video storage shape into parallel videos + notes arrays. */
export function normalizeUserData(userData: RawUserData): {
  videos: NormalizedVideo[];
  notes: NormalizedNote[];
} {
  const videos: NormalizedVideo[] = [];
  const notes: NormalizedNote[] = [];

  Object.entries(userData || {}).forEach(([videoId, entry]) => {
    if (!entry || !Array.isArray(entry.data)) return;
    videos.push({
      id: videoId,
      title: entry.heading,
      channel: entry.channelName,
      duration: entry.videoDuration,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      thumbnail: `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`,
      notesCount: entry.data.length,
    });
    entry.data.forEach((n, index) => {
      notes.push({
        id: `${videoId}-${index}`,
        videoId,
        timestamp: formatTimestamp(n.timestamp),
        timestampSeconds: n.timestamp,
        image: n.imgUrl,
        description: (n.imgText || "").trim(),
        createdAt:
          entry.updatedAt?.replace(/"/g, "") ?? new Date().toISOString(),
      });
    });
  });

  return { videos, notes };
}

/**
 * Email sanitised for use inside a Firestore doc ID. Firestore allows
 * `.` and `/` in doc IDs but we strip them anyway — `/` splits path
 * segments and `.` inside the ID makes copy-pasting into console URLs
 * confusing. Mirrors Android's `sharedDocId` sanitisation so the same
 * user ends up with the same prefix across surfaces.
 */
function safeEmail(email: string): string {
  return email.replace(/\//g, "_").replace(/\./g, "_");
}

/**
 * Unified note doc ID shared by Android, extension, and website.
 * Format: `${safeEmail}__${videoId}_${tsSec}`
 *
 * Why this exact shape:
 *   - **Deterministic.** Same (email, video, second-in-video) always
 *     maps to the same doc, so re-syncing merges in place instead of
 *     duplicating. A capture at 02:35 on the phone and the SAME
 *     capture re-pushed from the extension land on the same doc.
 *   - **Human readable in the Firebase console** — you can see at a
 *     glance which user + video + offset a doc represents, without
 *     opening the body.
 *   - **Byte-identical to Android's `FirestoreSync.sharedDocId`** so
 *     the three surfaces never diverge on naming.
 */
export function sharedNoteId(
  email: string,
  videoId: string,
  timestampSeconds: number,
): string {
  const tsSec = Math.max(0, Math.floor(timestampSeconds));
  // Firestore doc-id limit is 1500 bytes; email + videoId + offset is
  // tiny but take() as a defensive cap in case of a very long email.
  return `${safeEmail(email)}__${videoId}_${tsSec}`.slice(0, 1500);
}

/** Unified video doc ID. Matches Android's `sharedDocId(email, videoId)`. */
export function sharedVideoId(email: string, videoId: string): string {
  return `${safeEmail(email)}__${videoId}`.slice(0, 1500);
}

