// Pluggable backend dispatcher for the extension's "Sync Notes" action.
//
// Set `VITE_DB_BACKEND` in `.env` at build time:
//   VITE_DB_BACKEND=firebase   → use Firestore (default)
//   VITE_DB_BACKEND=supabase   → use Supabase
//
// Any other value (or unset) falls back to `firebase`.
import { syncToFirestore, pullFromFirestore } from "../firebase/notesSync"
import { syncToSupabase } from "../supabase/notesSync"
import type { RawUserData } from "./notesData"

export type DbBackend = "firebase" | "supabase"

export function getDbBackend(): DbBackend {
  // Vite inlines `import.meta.env.VITE_*` at build time.
  const raw = (import.meta.env.VITE_DB_BACKEND ?? "firebase").toLowerCase()
  return raw === "supabase" ? "supabase" : "firebase"
}

export interface SyncableVideo {
  id: string
  user_id: string
  [key: string]: unknown
}

export interface SyncableNote {
  id: string
  user_id: string
  videoId: string
  [key: string]: unknown
}

export async function syncNotes(params: {
  videos: SyncableVideo[]
  notes: SyncableNote[]
}): Promise<{
  backend: DbBackend
  videosWritten: number
  notesWritten: number
}> {
  const backend = getDbBackend()
  const result =
    backend === "supabase"
      ? await syncToSupabase(params)
      : await syncToFirestore(params)
  return { backend, ...result }
}

/**
 * Fetch every note + video for the signed-in user from the active backend
 * and return it in the `RawUserData` shape the extension stores locally.
 *
 * Supabase is intentionally not wired right now — per current scope we only
 * exercise the Firebase pull path. The branch is kept so adding Supabase
 * later is a one-line change.
 */
export async function pullNotes(email: string): Promise<RawUserData> {
  const backend = getDbBackend()
  if (backend === "supabase") {
    console.warn(
      "[dbBackend] pullNotes called with backend=supabase; not implemented — returning empty"
    )
    return {}
  }
  return await pullFromFirestore(email)
}
