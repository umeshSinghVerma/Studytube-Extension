"use client"

import { useState, useEffect } from "react"
import { Search, Expand, Play, Settings, User, FileText, BookOpen, Youtube, Sparkles } from "lucide-react"
import { Button } from "./components/ui/button"
import { Input } from "./components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs"
import { Card, CardContent } from "./components/ui/card"
import { ThemeProvider } from "./components/theme-provider"
import { ThemeToggle } from "./components/theme-toggle"
import type { FilterType } from "./components/filter-dropdown"
import { AllNotesView } from "./components/all-notes-view"
import { VideoNotesView } from "./components/video-notes-view"
// import { PlaylistView } from "./components/playlist-view"
import { HybridChat } from "./components/hybrid-chat"
import { LoadingSpinner } from "./components/loading-skeleton"
import { useVideos, useAllNotes } from "./hooks/use-api"
import { getAllData, getCurrentVideoId, isYoutube } from "./lib/utils"
import { UserButton } from "./components/google-auth/user-button"
import { useGoogleUser } from "./hooks/google-auth-context"
import { syncNotes } from "../lib/dbBackend"
import { compressImageDataUrl, dataUrlSize } from "../lib/imageCompress"
import { sharedNoteId, sharedVideoId } from "../lib/notesData"
import {
  getAutoSyncStatus,
  subscribeToAutoSyncStatus,
  type AutoSyncStatus,
} from "../lib/autoSync"

function StudyTubeExtension() {
  const [isOnYouTube, setIsOnYouTube] = useState(false)
  const [activeTab, setActiveTab] = useState("single")
  const [searchQuery, setSearchQuery] = useState("")
  const [currentFilter, setCurrentFilter] = useState<FilterType>("all")
  const [selectedVideoId, setSelectedVideoId] = useState<string | undefined>()
  const [searchLoading, setSearchLoading] = useState(false)
  const [error, setError] = useState("");
  const [notesSyncing, setNotesSyncing] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  // Live mirror of the background service worker's autosync status.
  // The SW is what actually drives per-note autosync; this just surfaces
  // what's happening so the user can see "synced 3s ago" / "retrying…".
  const [autoSync, setAutoSync] = useState<AutoSyncStatus>({
    phase: "idle",
    lastSyncedAt: null,
  });

  const user = useGoogleUser();

  // API hooks for global data
  const { videos } = useVideos()
  const { notes } = useAllNotes()

  // Debounced search
  useEffect(() => {
    if (searchQuery.trim()) {
      setSearchLoading(true)
      const timer = setTimeout(() => {
        setSearchLoading(false)
      }, 1000) // Simulate search delay
      return () => clearTimeout(timer)
    } else {
      setSearchLoading(false)
    }
  }, [searchQuery])

  useEffect(() => {
    async function isYoutubeOpen() {
      const isOnYouTubeVideo = await isYoutube();
      setIsOnYouTube(!!isOnYouTubeVideo);
    }
    async function setCurrentVideo() {
      const currentVideoId = await getCurrentVideoId();
      console.log("currentVideo", currentVideoId);
      setSelectedVideoId(currentVideoId ?? undefined);
    }
    isYoutubeOpen();
    setCurrentVideo();

  }, [])

  // Keep the autosync status display in sync with whatever the background
  // service worker is doing. One-time snapshot on mount + live subscription
  // via chrome.storage.onChanged for subsequent updates.
  useEffect(() => {
    getAutoSyncStatus().then(setAutoSync);
    const unsubscribe = subscribeToAutoSyncStatus(setAutoSync);
    return () => unsubscribe();
  }, []);

  const handleFilterChange = (filter: FilterType, videoId?: string) => {
    setCurrentFilter(filter)
    setSelectedVideoId(videoId)
  }

  const handleSearch = (query: string) => {
    setSearchQuery(query)
  }


  async function handleSync() {
    if (!user) {
      setError("Please sign in first");
      return;
    }

    const id = user.email;
    if (!id) {
      setError("Your Google account has no email address on it. Sign out and back in.");
      return;
    }
    const allData = await getAllData();

    try {
      setNotesSyncing(true);
      setError("");
      setSuccess(null);

      // ✅ 1. Attach shared doc ID + user email to each video.
      // Uses the same `sharedVideoId` scheme Android writes under so
      // the two surfaces always land on the same /videos/{docId}.
      const videosWithUser = allData.videos.map((video) => ({
        ...video,
        id: sharedVideoId(id, video.id),
        user_id: id,
      }));

      // ✅ 2. Hash + attach user ID + COMPRESS the screenshot data URL.
      // Firestore caps each document at 1MB; uncompressed 1080p screenshots
      // can be 500KB+ each, so we always re-encode to a smaller size first.
      // This happens in parallel across all notes for speed.
      let bytesBefore = 0;
      let bytesAfter = 0;
      const notesWithUser = await Promise.all(
        allData.notes.map(async (note) => {
          const originalImage = typeof note.image === "string" ? note.image : "";
          const compressedImage = originalImage
            ? await compressImageDataUrl(originalImage)
            : originalImage;
          bytesBefore += dataUrlSize(originalImage);
          bytesAfter += dataUrlSize(compressedImage);
          return {
            ...note,
            image: compressedImage,
            // Shared doc ID — same as Android's FirestoreSync.sharedDocId.
            // A capture at 02:35 ends up on the same /notes/{docId} no
            // matter which surface made it, so re-syncs merge.
            id: sharedNoteId(id, note.videoId, note.timestampSeconds),
            user_id: id,
          };
        })
      );
      const kbBefore = Math.round(bytesBefore / 1024);
      const kbAfter = Math.round(bytesAfter / 1024);
      console.info(
        `[sync] compressed screenshots ${kbBefore}KB → ${kbAfter}KB (${
          kbBefore > 0 ? Math.round((1 - bytesAfter / bytesBefore) * 100) : 0
        }% saved)`
      );

      // ✅ 3. Push both collections to whichever backend is active
      //       (set via VITE_DB_BACKEND; defaults to firebase).
      const { backend, videosWritten, notesWritten } = await syncNotes({
        videos: videosWithUser,
        notes: notesWithUser,
      });

      setSuccess(
        `✅ Synced ${videosWritten} videos + ${notesWritten} notes to ${backend}` +
          (bytesBefore > 0 ? ` · images ${kbBefore}KB → ${kbAfter}KB` : "")
      );
      setTimeout(() => setSuccess(null), 3000);
    } catch (error: any) {
      console.error("Sync error:", error);
      setError("Sync failed: " + error.message);
    } finally {
      setNotesSyncing(false);
    }
  }


  if (!isOnYouTube) {
    return (
      <div className="w-[400px] h-[600px] bg-gradient-to-br from-emerald-50 via-teal-50 to-cyan-50 dark:from-emerald-950/30 dark:via-teal-950/20 dark:to-cyan-950/10 dark:bg-background flex flex-col items-center justify-center p-8 relative overflow-hidden">
        {/* Background decoration */}
        <div className="absolute inset-0 bg-grid-pattern opacity-5"></div>
        <div className="absolute top-10 right-10 w-32 h-32 bg-emerald-200/20 rounded-full blur-3xl"></div>
        <div className="absolute bottom-10 left-10 w-24 h-24 bg-teal-200/20 rounded-full blur-2xl"></div>

        {/* Theme Toggle */}
        <div className="absolute top-4 right-4 z-10">
          <ThemeToggle />
        </div>

        {/* StudyTube Logo */}
        <div className="text-center mb-8 relative z-10">
          <div className="flex items-center justify-center mb-6">
            <div className="relative">
              <div className="w-20 h-20 bg-gradient-to-br from-emerald-400 via-teal-500 to-cyan-500 rounded-2xl flex items-center justify-center shadow-2xl shadow-emerald-500/25 transform rotate-3">
                <FileText className="w-10 h-10 text-white" />
              </div>
              <div className="absolute -top-2 -right-2 w-6 h-6 bg-gradient-to-r from-yellow-400 to-orange-500 rounded-full flex items-center justify-center">
                <Sparkles className="w-3 h-3 text-white" />
              </div>
            </div>
          </div>
          <h1 className="text-4xl font-bold bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-600 bg-clip-text text-transparent mb-2 pb-2">
            StudyTube
          </h1>
          <p className="text-sm text-muted-foreground font-medium">Your YouTube Study Companion</p>
          <div className="flex items-center justify-center gap-1 mt-2">
            <div className="w-2 h-2 bg-emerald-400 rounded-full animate-pulse"></div>
            <div className="w-2 h-2 bg-teal-400 rounded-full animate-pulse delay-100"></div>
            <div className="w-2 h-2 bg-cyan-400 rounded-full animate-pulse delay-200"></div>
          </div>
        </div>

        {/* Message */}
        <div className="text-center max-w-xs relative z-10">
          <div className="mb-6">
            <div className="inline-flex items-center gap-2 px-4 py-2 bg-white/80 dark:bg-card/80 backdrop-blur-sm rounded-full border border-emerald-200 dark:border-emerald-800/30 shadow-lg">
              <Youtube className="w-4 h-4 text-red-500" />
              <span className="text-sm font-medium text-foreground">Ready to capture knowledge</span>
            </div>
          </div>

          <p className="text-foreground text-lg leading-relaxed mb-6 font-medium">
            Open a YouTube video to start working
          </p>

          <div className="p-6 bg-white/60 dark:bg-card/60 backdrop-blur-sm rounded-2xl border border-emerald-100 dark:border-emerald-800/30 shadow-xl">
            <div className="flex items-center justify-center mb-4">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 bg-emerald-100 dark:bg-emerald-900/30 rounded-lg flex items-center justify-center">
                  <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div className="w-8 h-8 bg-teal-100 dark:bg-teal-900/30 rounded-lg flex items-center justify-center">
                  <Youtube className="w-4 h-4 text-red-500" />
                </div>
                <div className="w-8 h-8 bg-cyan-100 dark:bg-cyan-900/30 rounded-lg flex items-center justify-center">
                  <Sparkles className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                </div>
              </div>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed">
              Navigate to any YouTube video and this extension will help you capture, organize, and export your study
              notes with beautiful PDFs.
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="w-[400px] h-[600px] bg-background flex flex-col overflow-hidden">
      {/* Header */}
      <div className="bg-card border-b border-border p-3 flex items-center gap-2 flex-shrink-0 min-w-0">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <div className="w-6 h-6 bg-gradient-to-br from-emerald-400 to-teal-500 rounded flex items-center justify-center flex-shrink-0">
            <FileText className="w-3 h-3 text-white" />
          </div>
          <span className="text-sm font-semibold text-foreground whitespace-nowrap">StudyTube</span>
        </div>

        {/* Search Bar */}
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-2 top-1/2 transform -translate-y-1/2 w-3 h-3 text-muted-foreground" />
          {searchLoading && (
            <div className="absolute right-2 top-1/2 transform -translate-y-1/2">
              <LoadingSpinner size="sm" />
            </div>
          )}
          <Input
            placeholder="Search notes..."
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
            className="pl-7 pr-8 h-7 text-xs border-border focus:border-emerald-300 focus:ring-emerald-200 dark:focus:border-emerald-600 w-full"
          />
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-1 flex-shrink-0">
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs"
            onClick={() => {
              // Base URL for the companion StudyTube web app. Overridable
              // via VITE_WEBSITE_URL at build time so forks / dev builds can
              // point at their own deployment or `http://localhost:3000`.
              const baseUrl =
                (import.meta as { env?: Record<string, string | undefined> })
                  .env?.VITE_WEBSITE_URL || "https://studytube-beta.vercel.app";
              const url = `${baseUrl.replace(/\/$/, "")}/dashboard/learn?v=${encodeURIComponent(selectedVideoId ?? "123")}`;
              chrome.tabs.create({ url });
            }}
          >
            <Expand className="w-3 h-3" />
          </Button>
          <ThemeToggle />
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden min-w-0">
        {/* Sidebar */}
        <div className="w-16 bg-muted/30 border-r border-border flex flex-col flex-shrink-0">
          <Tabs value={activeTab} onValueChange={setActiveTab} orientation="vertical" className="flex-1">
            <TabsList className="flex flex-col h-full w-full bg-transparent p-1 gap-1">
              <TabsTrigger
                value="single"
                className="w-full h-12 flex flex-col items-center justify-center text-xs data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-400 hover:bg-muted"
              >
                <Play className="w-4 h-4 mb-1" />
                <span className="text-[10px]">Video</span>
              </TabsTrigger>
              <TabsTrigger
                value="all"
                className="w-full h-12 flex flex-col items-center justify-center text-xs data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-400 hover:bg-muted"
              >
                <BookOpen className="w-4 h-4 mb-1" />
                <span className="text-[10px]">All</span>
              </TabsTrigger>
              <TabsTrigger
                value="ai"
                className="w-full h-12 flex flex-col items-center justify-center text-xs data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-400 hover:bg-muted"
              >
                <Sparkles className="w-4 h-4 mb-1" />
                <span className="text-[10px]">AI</span>
              </TabsTrigger>
              {/* <TabsTrigger
                value="playlist"
                className="w-full h-12 flex flex-col items-center justify-center text-xs data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-400 hover:bg-muted"
              >
                <FolderOpen className="w-4 h-4 mb-1" />
                <span className="text-[10px]">Playlist</span>
              </TabsTrigger> */}
              <TabsTrigger
                value="settings"
                className="w-full h-12 flex flex-col items-center justify-center text-xs data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-400 hover:bg-muted"
              >
                <Settings className="w-4 h-4 mb-1" />
                <span className="text-[10px]">Settings</span>
              </TabsTrigger>
              <TabsTrigger
                value="user"
                className="w-full h-12 flex flex-col items-center justify-center text-xs data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-400 hover:bg-muted mt-auto"
              >
                <User className="w-4 h-4 mb-1" />
                <span className="text-[10px]">User</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {/* Main Content */}
        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          <Tabs value={activeTab} className="flex-1 flex flex-col overflow-hidden">
            <TabsContent value="single" className="flex-1 p-4 m-0 overflow-hidden">
              <VideoNotesView
                searchQuery={searchQuery}
                currentFilter={currentFilter}
                selectedVideoId={selectedVideoId}
                onFilterChange={handleFilterChange}
              />
            </TabsContent>

            <TabsContent value="all" className="flex-1 p-4 m-0 overflow-hidden">
              <AllNotesView searchQuery={searchQuery} />
            </TabsContent>

            <TabsContent value="ai" className="flex-1 p-4 m-0 overflow-hidden">
              <HybridChat videoId={selectedVideoId} />
            </TabsContent>

            {/* <TabsContent value="playlist" className="flex-1 p-4 m-0 overflow-hidden">
              <PlaylistView />
            </TabsContent> */}

            <TabsContent value="settings" className="flex-1 p-4 m-0 overflow-hidden">
              <div className="h-full flex flex-col overflow-hidden">
                <h3 className="text-sm font-semibold text-foreground mb-3 flex-shrink-0">Settings</h3>
                <div className="flex-1 overflow-y-auto overflow-x-hidden studytube-scrollbar">
                  <Card className="border-border/50">
                    <CardContent className="p-4">
                      <div className="space-y-4">
                        <div>
                          <label className="text-xs font-medium text-foreground">Theme</label>
                          <div className="mt-1 flex gap-2">
                            <ThemeToggle />
                            <span className="text-xs text-muted-foreground">Toggle dark/light mode</span>
                          </div>
                        </div>
                        <div>
                          <label className="text-xs font-medium text-foreground">Auto-capture screenshots</label>
                          <div className="mt-1">
                            <Button size="sm" variant="outline" className="text-xs h-6">
                              Enabled
                            </Button>
                          </div>
                        </div>
                        <div>
                          <label className="text-xs font-medium text-foreground">Export format</label>
                          <div className="mt-1">
                            <Button size="sm" variant="outline" className="text-xs h-6">
                              PDF with Images
                            </Button>
                          </div>
                        </div>
                        <div>
                          <label className="text-xs font-medium text-foreground">Note compilation</label>
                          <div className="mt-1">
                            <Button size="sm" variant="outline" className="text-xs h-6">
                              Auto-compile per video
                            </Button>
                          </div>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="user" className="flex-1 p-4 m-0 overflow-hidden">
              <div className="h-full flex flex-col overflow-hidden">
                <h3 className="text-sm font-semibold text-foreground mb-3 flex-shrink-0">User Profile</h3>
                <div className="flex-1 overflow-y-auto overflow-x-hidden studytube-scrollbar">
                  <Card className="border-border/50">
                    <CardContent className="p-4">
                      <div className="text-center">
                        <UserButton />
                        {user ?
                          (<>
                            <p className="text-sm font-medium text-foreground">{user.name}</p>
                            <p className="text-xs text-muted-foreground">{user.email}</p>
                            <div className="mt-3 space-y-2">
                              <div className="text-xs text-muted-foreground">
                                <span className="font-medium">{videos.length}</span> videos studied
                              </div>
                              <div className="text-xs text-muted-foreground">
                                <span className="font-medium">{notes.length}</span> notes compiled
                              </div>
                            </div>
                            <div className="mt-3 text-[11px] text-muted-foreground">
                              <AutoSyncPill status={autoSync} />
                            </div>
                            <Button onClick={handleSync} className="mt-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-7">
                              {notesSyncing ? "Syncing" : "Sync Now"}
                            </Button>
                            {error && <div className="text-red-700 text-sm">* {error}</div>}
                            {success && <div className="text-green-700 text-sm mt-2">{success}</div>}
                          </>)
                          : null}
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  )
}

export default function Popup() {
  return (
    <ThemeProvider defaultTheme="light" storageKey="studytube-ui-theme">
      <StudyTubeExtension />
    </ThemeProvider>
  )
}

/**
 * Compact one-line pill rendering the live background autosync status.
 * Mirrors what's in chrome.storage.session, updated via the subscription
 * installed in the parent component's useEffect.
 */
function AutoSyncPill({ status }: { status: AutoSyncStatus }) {
  if (status.phase === "idle") {
    return <span>Autosync ready · take a note on any video</span>
  }
  if (status.phase === "syncing") {
    return (
      <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
        <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse" />
        Syncing to Firestore…
      </span>
    )
  }
  if (status.phase === "synced") {
    return (
      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
        Synced {status.notesWritten} notes · {formatAgo(status.lastSyncedAt)}
      </span>
    )
  }
  // error
  const until = Math.max(0, status.nextAttemptAt - Date.now())
  return (
    <span
      className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400"
      title={status.message}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
      Sync queued · retrying in {formatDuration(until)}
    </span>
  )
}

/** "3s ago", "5m ago", "2h ago" */
function formatAgo(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp)
  if (diff < 60_000) return `${Math.round(diff / 1000)}s ago`
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`
  return `${Math.round(diff / 3_600_000)}h ago`
}

/** "30s", "2m", "1h" */
function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`
  return `${Math.round(ms / 3_600_000)}h`
}
