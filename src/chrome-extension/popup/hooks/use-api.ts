"use client"
import { useState, useEffect } from "react"
import { api } from "../lib/api"
import type { Note, Video } from "../lib/mock-data"

/**
 * Subscribe a callback to `chrome.storage.local.userData` changes.
 * Fires whenever anything mutates that key — including the Firestore
 * pull merging in Android-captured notes after the popup has already
 * mounted. Returns a cleanup that removes the listener.
 *
 * Guarded against non-extension contexts (Vitest, SSR) where
 * `chrome.storage` is undefined.
 */
function onUserDataChanged(cb: () => void): () => void {
  if (
    typeof chrome === "undefined" ||
    !chrome.storage ||
    !chrome.storage.onChanged
  ) {
    return () => {}
  }
  const handler = (
    changes: { [key: string]: chrome.storage.StorageChange },
    area: chrome.storage.AreaName,
  ) => {
    if (area === "local" && changes.userData) cb()
  }
  chrome.storage.onChanged.addListener(handler)
  return () => chrome.storage.onChanged.removeListener(handler)
}

export function useVideos() {
  const [videos, setVideos] = useState<Video[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const fetchVideos = async () => {
      try {
        setLoading(true)
        const response = await api.getVideos()
        if (cancelled) return
        if (response.success) {
          setVideos(response.data)
        } else {
          setError(response.message || "Failed to fetch videos")
        }
      } catch (err) {
        if (!cancelled) setError("Network error occurred")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    fetchVideos()
    // Re-fetch whenever userData changes (e.g. Firestore pull brings
    // in Android captures after the popup opened).
    const unsub = onUserDataChanged(fetchVideos)
    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  return { videos, loading, error }
}

export function useAllNotes() {
  const [notes, setNotes] = useState<Note[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const fetchNotes = async () => {
      try {
        setLoading(true)
        const response = await api.getAllNotes()
        if (cancelled) return
        if (response.success) {
          setNotes(response.data)
        } else {
          setError(response.message || "Failed to fetch notes")
        }
      } catch (err) {
        if (!cancelled) setError("Network error occurred")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    fetchNotes()
    const unsub = onUserDataChanged(fetchNotes)
    return () => {
      cancelled = true
      unsub()
    }
  }, [])

  return { notes, loading, error }
}

export function useVideoNotes(videoId: string) {
  const [notes, setNotes] = useState<Note[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!videoId) return
    let cancelled = false
    const fetchVideoNotes = async () => {
      try {
        setLoading(true)
        const response = await api.getVideoNotes(videoId)
        if (cancelled) return
        if (response.success) {
          setNotes(response.data)
        } else {
          setError(response.message || "Failed to fetch video notes")
        }
      } catch (err) {
        if (!cancelled) setError("Network error occurred")
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    fetchVideoNotes()
    const unsub = onUserDataChanged(fetchVideoNotes)
    return () => {
      cancelled = true
      unsub()
    }
  }, [videoId])

  return { notes, loading, error }
}

export function useCurrentVideo() {
  const [video, setVideo] = useState<Video | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

useEffect(() => {
  if (video !== undefined ) return;

  const fetchCurrentVideo = async () => {
    try {
      setLoading(true);
      const response = await api.getCurrentVideo();
      console.log("response",response);
      if (response.success) {
        setVideo(response.data);
      } else {
        setError(response.message || "Failed to fetch current video");
      }
    } catch (err) {
      setError("Network error occurred");
    } finally {
      setLoading(false);
    }
  };

  fetchCurrentVideo();
}, [video]);

  return { video, loading, error }
}

export function useSearch() {
  const [results, setResults] = useState<Note[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const search = async (query: string) => {
    if (!query.trim()) {
      setResults([])
      return
    }

    try {
      setLoading(true)
      setError(null)
      const response = await api.searchNotes(query)
      if (response.success) {
        setResults(response.data)
      } else {
        setError(response.message || "Search failed")
      }
    } catch (err) {
      setError("Search error occurred")
    } finally {
      setLoading(false)
    }
  }

  return { results, loading, error, search }
}
