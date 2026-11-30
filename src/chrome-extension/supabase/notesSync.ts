// Supabase implementation of the "Sync Notes" action.
// Pushes the user's locally-captured videos + notes up to Supabase tables.
// The Firestore equivalent lives in `../firebase/notesSync.ts`.
import { getSupabase } from "./config"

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

export async function syncToSupabase(params: {
  videos: SyncableVideo[]
  notes: SyncableNote[]
}): Promise<{ videosWritten: number; notesWritten: number }> {
  const supabase = getSupabase()

  const { error: videoError } = await supabase
    .from("videos")
    .upsert(params.videos, { onConflict: "id" })
  if (videoError) throw videoError

  const { error: noteError } = await supabase
    .from("notes")
    .upsert(params.notes, { onConflict: "id" })
  if (noteError) throw noteError

  return {
    videosWritten: params.videos.length,
    notesWritten: params.notes.length,
  }
}
