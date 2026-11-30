// Hybrid AI chat panel.
//
// Lets the user ask a question about the currently open YouTube video.
// Routes the request through Firebase AI Logic's hybrid inference:
//   - On-device (Gemini Nano 4 via Chrome) when available — free, offline, private.
//   - Cloud (Gemini Developer API via Firebase AI Logic) when not.
//
// The user can also override the routing to force on-device-only or
// cloud-only, which is useful for demos and for showing judges the
// before/after difference during the submission video.

import { useEffect, useRef, useState } from "react";
import {
  Send,
  Cpu,
  Cloud,
  Zap,
  Sparkles,
  Loader2,
  Download,
  Square,
  Trash2,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./ui/select";
import {
  hybridGenerateStream,
  getOnDeviceAvailability,
  chooseEffectiveMode,
  downloadOnDeviceModel,
  type InferenceMode,
  type InferenceSource,
  type OnDeviceAvailability,
} from "../../firebase/ai";
import {
  prepareTranscript,
  retrieveRelevantChunks,
  formatChunksForPrompt,
  type TranscriptChunk,
} from "../../lib/transcript";
import type MiniSearch from "minisearch";

interface ChatMessage {
  role: "user" | "assistant";
  text: string;
  source?: InferenceSource;
}

interface HybridChatProps {
  videoId?: string;
  videoTitle?: string;
}

const SYSTEM_PROMPT = (
  videoTitle: string | undefined,
  videoId: string | undefined,
  transcriptContext: string
) => {
  const header = `You are a concise study assistant helping a student understand a YouTube video.
Current video: ${videoTitle || "(unknown title)"}${videoId ? ` (id: ${videoId})` : ""}.

Answer in Markdown. Use short headings and bullet lists. Keep answers under
200 words unless the user explicitly asks for detail.`;

  if (!transcriptContext) {
    return `${header}

No transcript is available for this video yet. If the user asks about specific
content of the video, say the transcript is loading / unavailable and offer
to answer general questions instead.`.trim();
  }

  return `${header}

Ground EVERY factual claim in the transcript excerpts below. If the excerpts
don't contain the answer, say so explicitly — do not invent facts. When you
reference a moment in the video, cite the timestamp in square brackets like
[2:35].

RELEVANT TRANSCRIPT EXCERPTS (ordered by relevance to the question):
${transcriptContext}`.trim();
};

// Storage key for the per-video chat history. Prefix keeps it namespaced
// so it doesn't collide with other extension storage keys.
const chatStorageKey = (videoId: string) => `hybridChat:${videoId}`;

export function HybridChat({ videoId, videoTitle }: HybridChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<InferenceMode>("prefer_on_device");
  const [onDeviceStatus, setOnDeviceStatus] =
    useState<OnDeviceAvailability | null>(null);
  const [sending, setSending] = useState(false);
  // 0..1 during download, null when not downloading. Separate from
  // onDeviceStatus so we can show a live progress bar.
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // AbortController for the in-flight generation. Kept in a ref so the
  // Stop button can reach it without triggering re-renders.
  const abortRef = useRef<AbortController | null>(null);
  // Guard so the first "hydrate from storage" doesn't immediately write
  // back an empty array and wipe the saved chat for this video.
  const hydratedRef = useRef(false);
  // "Is the user currently near the bottom of the scrollable area?"
  // Used to decide whether to auto-scroll on new chunks. If they've
  // scrolled up to read earlier content, we leave their position alone
  // so streaming doesn't yank them back down. Resumes once they scroll
  // back to the bottom themselves.
  const stickToBottomRef = useRef(true);
  // Transcript state: chunks + BM25 index, loaded lazily per video.
  type TranscriptState =
    | { status: "idle" }
    | { status: "loading" }
    | {
        status: "ready";
        chunks: TranscriptChunk[];
        index: MiniSearch<TranscriptChunk>;
      }
    | { status: "error"; message: string };
  const [transcript, setTranscript] = useState<TranscriptState>({
    status: "idle",
  });

  // Probe real availability so the badge honestly reflects what will happen.
  useEffect(() => {
    getOnDeviceAvailability().then(setOnDeviceStatus);
  }, []);

  // Load this video's saved chat whenever the active video changes.
  // The chat is scoped per-video so switching YouTube tabs gives you
  // a fresh conversation, and coming back restores the old one.
  useEffect(() => {
    hydratedRef.current = false;
    if (!videoId) {
      setMessages([]);
      hydratedRef.current = true;
      return;
    }
    const key = chatStorageKey(videoId);
    chrome.storage.local.get(key).then((res) => {
      const saved = res[key] as ChatMessage[] | undefined;
      setMessages(Array.isArray(saved) ? saved : []);
      hydratedRef.current = true;
    });
  }, [videoId]);

  // Persist every change to the current video's chat to chrome.storage.local.
  // Guard behind `hydratedRef` so we don't overwrite saved state with [].
  useEffect(() => {
    if (!hydratedRef.current || !videoId) return;
    const key = chatStorageKey(videoId);
    // Fire-and-forget; errors are non-critical.
    chrome.storage.local.set({ [key]: messages }).catch((err) => {
      console.warn("[HybridChat] failed to persist chat:", err);
    });
  }, [messages, videoId]);

  // If the user leaves while a stream is in flight, abort it so the
  // background doesn't keep burning tokens on an answer no one will see.
  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  // Fetch + chunk + index this video's transcript on video change.
  // Cached inside transcript.ts, so switching tabs back is instant.
  useEffect(() => {
    if (!videoId) {
      setTranscript({ status: "idle" });
      return;
    }
    let cancelled = false;
    setTranscript({ status: "loading" });
    prepareTranscript(videoId)
      .then(({ chunks, index }) => {
        if (cancelled) return;
        console.info(
          "[HybridChat] transcript ready —",
          chunks.length,
          "chunks for",
          videoId
        );
        setTranscript({ status: "ready", chunks, index });
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn("[HybridChat] transcript load failed:", err);
        setTranscript({
          status: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  // Kick off the Gemini Nano download. Progress is streamed from Chrome's
  // Prompt API via the Firebase AI Logic SDK's `initializeDeviceModel`.
  async function handleDownloadNano() {
    setDownloadError(null);
    setDownloadProgress(0);
    try {
      await downloadOnDeviceModel((fraction) => setDownloadProgress(fraction));
      // Re-probe availability so the badge flips to "Nano ready".
      const after = await getOnDeviceAvailability();
      setOnDeviceStatus(after);
    } catch (err) {
      console.error("[HybridChat] Nano download failed:", err);
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadProgress(null);
    }
  }

  // Follow the bottom of the chat as new chunks stream in — but only if
  // the user hasn't deliberately scrolled up. Scroll events update
  // `stickToBottomRef`; the effect reads it and respects their choice.
  useEffect(() => {
    if (!stickToBottomRef.current || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  // Attach a scroll listener to detect when the user has moved away from
  // the bottom (pausing auto-follow) and when they've come back (resuming).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      // "Near the bottom" = within 32px of the max scroll. Allows room
      // for sub-pixel rounding and small line-height drift.
      const atBottom =
        el.scrollHeight - el.scrollTop - el.clientHeight < 32;
      stickToBottomRef.current = atBottom;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  async function handleSend() {
    const trimmed = input.trim();
    if (!trimmed || sending) return;

    // Pick the mode that will actually work RIGHT NOW. If the user asked
    // for hybrid/prefer_on_device but Nano is still downloading, this
    // routes to cloud so they get an answer in 2s instead of hanging for
    // several minutes waiting on the download.
    const availability = onDeviceStatus ?? (await getOnDeviceAvailability());
    const effectiveMode = chooseEffectiveMode(mode, availability);
    if (effectiveMode !== mode) {
      console.info(
        "[HybridChat] user asked for",
        mode,
        "but on-device is",
        availability,
        "→ routing via",
        effectiveMode
      );
    }

    // Push the user message and an empty assistant slot we'll stream into.
    const nextMessages: ChatMessage[] = [
      ...messages,
      { role: "user", text: trimmed },
      { role: "assistant", text: "", source: optimisticSource(effectiveMode) },
    ];
    setMessages(nextMessages);
    setInput("");
    setSending(true);
    // Sending a new prompt always means the user wants to see it +
    // the incoming reply, so re-enable auto-scroll even if they'd
    // scrolled up during the last response.
    stickToBottomRef.current = true;

    // Build the conversation history in the shape hybridGenerateStream expects:
    // flat array of alternating user/assistant strings.
    const history = messages.map((m) => m.text);

    // Retrieve the most relevant transcript chunks for THIS question and
    // only inject those into the system prompt. Keeps us well under Nano's
    // ~6k-token context window while still giving the model real grounding.
    let transcriptContext = "";
    if (transcript.status === "ready") {
      const topChunks = retrieveRelevantChunks(
        transcript.index,
        transcript.chunks,
        trimmed,
        5
      );
      transcriptContext = formatChunksForPrompt(topChunks);
      console.info(
        "[HybridChat] retrieved",
        topChunks.length,
        "chunks for prompt:",
        topChunks.map((c) => c.id)
      );
    }

    // Fresh AbortController per request so the Stop button can cancel it.
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const { source } = await hybridGenerateStream({
        prompt: trimmed,
        history,
        systemInstruction: SYSTEM_PROMPT(videoTitle, videoId, transcriptContext),
        mode: effectiveMode,
        signal: controller.signal,
        onChunk: (chunkText) => {
          setMessages((prev) => {
            const copy = prev.slice();
            const last = copy[copy.length - 1];
            if (last && last.role === "assistant") {
              copy[copy.length - 1] = { ...last, text: last.text + chunkText };
            }
            return copy;
          });
        },
      });
      // Fix up the source once the SDK tells us what actually ran.
      setMessages((prev) => {
        const copy = prev.slice();
        const last = copy[copy.length - 1];
        if (last && last.role === "assistant") {
          copy[copy.length - 1] = { ...last, source };
        }
        return copy;
      });
    } catch (err) {
      console.error("[HybridChat] stream failed:", err);
      setMessages((prev) => {
        const copy = prev.slice();
        const last = copy[copy.length - 1];
        if (last && last.role === "assistant") {
          copy[copy.length - 1] = {
            ...last,
            text: (last.text || "") +
              "\n\n⚠️ Error: " + (err instanceof Error ? err.message : String(err)),
          };
        }
        return copy;
      });
    } finally {
      setSending(false);
      // Clear the controller so a stale reference doesn't get aborted later.
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  /** Cancel the in-flight generation. Whatever text has streamed so far stays. */
  function handleStop() {
    abortRef.current?.abort();
    setSending(false);
  }

  /** Wipe this video's chat (both React state and chrome.storage). */
  function handleClear() {
    setMessages([]);
    if (videoId) {
      chrome.storage.local.remove(chatStorageKey(videoId)).catch(() => {});
    }
  }

  // Show the download affordance when Nano is downloadable OR currently
  // downloading (from a previous popup session). A non-null progress
  // value means we're actively downloading right now.
  const isDownloading = downloadProgress !== null;
  const showDownloadUI =
    onDeviceStatus === "downloadable" ||
    onDeviceStatus === "downloading" ||
    isDownloading;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header strip: on-device capability + mode selector */}
      <div className="flex-shrink-0 flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
          {onDeviceStatus === null && (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" /> checking device…
            </span>
          )}
          {onDeviceStatus === "available" && (
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <Zap className="w-3 h-3" /> Nano ready
            </span>
          )}
          {onDeviceStatus === "downloading" && !isDownloading && (
            <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
              <Loader2 className="w-3 h-3 animate-spin" /> Nano downloading…
            </span>
          )}
          {onDeviceStatus === "downloadable" && !isDownloading && (
            <span className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400">
              <Cloud className="w-3 h-3" /> Cloud (Nano pending)
            </span>
          )}
          {onDeviceStatus === "unavailable" && (
            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
              <Cloud className="w-3 h-3" /> Cloud only
            </span>
          )}
          {/* Transcript indicator — tells the user whether answers are
              grounded on the real video or just inferred from the ID. */}
          {transcript.status === "loading" && (
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              · <Loader2 className="w-3 h-3 animate-spin" /> transcript…
            </span>
          )}
          {transcript.status === "ready" && (
            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              · ✓ transcript {transcript.chunks.length} chunks
            </span>
          )}
          {transcript.status === "error" && (
            <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
              · no transcript
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {messages.length > 0 && !sending && (
            <Button
              onClick={handleClear}
              size="sm"
              variant="ghost"
              className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground"
              title="Clear this video's chat"
            >
              <Trash2 className="w-3 h-3" />
            </Button>
          )}
          <Select value={mode} onValueChange={(v) => setMode(v as InferenceMode)}>
            <SelectTrigger className="h-6 text-[10px] w-[120px] border-0 shadow-none bg-muted/40 focus:ring-0 focus:ring-offset-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="prefer_on_device">hybrid (auto)</SelectItem>
              <SelectItem value="only_on_device">on-device only</SelectItem>
              <SelectItem value="only_in_cloud">cloud only</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Download affordance: appears when Nano is downloadable so the user
          can install the on-device model in one click (and watch progress). */}
      {showDownloadUI && (
        <div className="flex-shrink-0 mb-2 p-2 rounded-md border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/70 dark:bg-emerald-950/30">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-emerald-800 dark:text-emerald-300">
              <Cpu className="w-3 h-3" />
              <span className="font-medium">Install Gemini Nano on-device</span>
            </div>
            {!isDownloading && (
              <Button
                onClick={handleDownloadNano}
                size="sm"
                className="h-6 px-2 text-[10px] bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                <Download className="w-3 h-3 mr-1" /> Download
              </Button>
            )}
          </div>
          <p className="mt-1 text-[10px] text-emerald-700/80 dark:text-emerald-400/70">
            ~1.5 GB one-time download. After this, answers run free, offline,
            and private — no network round-trip.
          </p>
          {isDownloading && (
            <div className="mt-2">
              <div className="w-full h-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.round((downloadProgress ?? 0) * 100)}%` }}
                />
              </div>
              <p className="mt-1 text-[10px] text-emerald-700 dark:text-emerald-400">
                Downloading… {Math.round((downloadProgress ?? 0) * 100)}%
              </p>
            </div>
          )}
          {downloadError && (
            <p className="mt-1 text-[10px] text-red-600 dark:text-red-400">
              ⚠️ {downloadError}
            </p>
          )}
        </div>
      )}

      {/* Message list */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overflow-x-hidden pr-1 studytube-scrollbar"
      >
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center text-xs text-muted-foreground px-4">
            <Sparkles className="w-6 h-6 mb-2 text-emerald-500" />
            <p className="font-medium text-foreground mb-1">Ask about this video</p>
            <p>
              Short questions run on-device with Gemini Nano when your Chrome
              supports it. Longer prompts fall back to the cloud automatically.
            </p>
          </div>
        )}
        {messages.map((msg, i) => (
          <MessageBubble key={i} message={msg} />
        ))}
      </div>

      {/* Composer */}
      <div className="flex-shrink-0 mt-2 flex items-center gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder={videoId ? "Ask about this video…" : "Ask anything…"}
          disabled={sending}
          className="h-8 text-xs border-0 shadow-none bg-muted/40 focus-visible:ring-0 focus-visible:ring-offset-0"
        />
        {sending ? (
          <Button
            onClick={handleStop}
            size="sm"
            className="h-8 px-3 bg-foreground text-background hover:bg-foreground/85"
            title="Stop generating"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
          </Button>
        ) : (
          <Button
            onClick={handleSend}
            disabled={!input.trim()}
            size="sm"
            className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white px-3"
            title="Send (Enter)"
          >
            <Send className="w-3 h-3" />
          </Button>
        )}
      </div>
    </div>
  );
}

function optimisticSource(mode: InferenceMode): InferenceSource {
  if (mode === "only_on_device") return "on-device";
  if (mode === "only_in_cloud") return "cloud";
  return "on-device"; // hybrid prefers on-device when available
}

function MessageBubble({ message }: { message: ChatMessage }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end mb-2">
        <div className="max-w-[85%] rounded-lg bg-emerald-600 text-white px-3 py-2 text-xs whitespace-pre-wrap">
          {message.text}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start mb-2">
      <div className="max-w-[90%] rounded-lg bg-muted/60 border border-border/50 px-3 py-2 text-xs text-foreground">
        {message.text ? (
          <MarkdownContent text={message.text} />
        ) : (
          <span className="text-muted-foreground">Thinking…</span>
        )}
      </div>
      {message.source && message.text && (
        <SourceBadge source={message.source} />
      )}
    </div>
  );
}

/**
 * Render the model's reply as real markdown (bold, headings, bullets,
 * code, tables, links) instead of the raw `**...**` characters. Styled
 * to be compact enough for the 400px-wide popup — we override every
 * element to small, tight spacing so the chat stays readable.
 */
function MarkdownContent({ text }: { text: string }) {
  return (
    <div className="chat-markdown text-xs leading-snug">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // Trim vertical rhythm so headings don't dwarf the bubble.
          h1: (props) => (
            <h1 className="text-sm font-semibold mt-2 mb-1" {...props} />
          ),
          h2: (props) => (
            <h2 className="text-sm font-semibold mt-2 mb-1" {...props} />
          ),
          h3: (props) => (
            <h3 className="text-xs font-semibold mt-2 mb-1" {...props} />
          ),
          h4: (props) => (
            <h4 className="text-xs font-semibold mt-1.5 mb-0.5" {...props} />
          ),
          p: (props) => <p className="mb-1.5 last:mb-0" {...props} />,
          ul: (props) => (
            <ul className="list-disc pl-4 mb-1.5 space-y-0.5" {...props} />
          ),
          ol: (props) => (
            <ol className="list-decimal pl-4 mb-1.5 space-y-0.5" {...props} />
          ),
          li: (props) => <li className="leading-snug" {...props} />,
          strong: (props) => <strong className="font-semibold" {...props} />,
          em: (props) => <em className="italic" {...props} />,
          a: (props) => (
            <a
              className="text-emerald-700 dark:text-emerald-400 underline"
              target="_blank"
              rel="noreferrer noopener"
              {...props}
            />
          ),
          code: ({ className, children, ...rest }) => {
            const isBlock = className?.includes("language-");
            if (isBlock) {
              return (
                <code
                  className="block p-2 my-1.5 rounded bg-muted/80 text-[11px] overflow-x-auto font-mono"
                  {...rest}
                >
                  {children}
                </code>
              );
            }
            return (
              <code
                className="px-1 py-0.5 rounded bg-muted/70 text-[11px] font-mono"
                {...rest}
              >
                {children}
              </code>
            );
          },
          pre: (props) => (
            <pre className="my-1.5 rounded bg-muted/80 overflow-x-auto" {...props} />
          ),
          blockquote: (props) => (
            <blockquote
              className="border-l-2 border-muted-foreground/40 pl-2 italic text-muted-foreground my-1.5"
              {...props}
            />
          ),
          hr: () => <hr className="my-2 border-border/60" />,
          table: (props) => (
            <table className="my-1.5 border-collapse text-[11px]" {...props} />
          ),
          th: (props) => (
            <th
              className="border border-border/60 px-1.5 py-0.5 font-semibold text-left"
              {...props}
            />
          ),
          td: (props) => (
            <td className="border border-border/60 px-1.5 py-0.5" {...props} />
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function SourceBadge({ source }: { source: InferenceSource }) {
  if (source === "on-device") {
    return (
      <span className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 text-[9px] font-medium">
        <Cpu className="w-2.5 h-2.5" /> on-device · free · offline
      </span>
    );
  }
  if (source === "cloud") {
    return (
      <span className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-400 text-[9px] font-medium">
        <Cloud className="w-2.5 h-2.5" /> cloud · Firebase AI Logic
      </span>
    );
  }
  return null;
}
