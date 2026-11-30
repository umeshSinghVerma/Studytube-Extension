// YouTube transcript fetching + chunking + retrieval for the StudyTube
// extension chat.
//
// Why this module exists:
//   On-device Gemini Nano has a tiny context window (~6k tokens). You
//   can't just dump a 30-minute transcript into the system prompt — it
//   gets truncated and the model answers from the first few minutes. We
//   need BM25-style retrieval: chunk the transcript, index it, and for
//   each user question grab only the 3–5 most relevant chunks and pass
//   those as grounding context.
//
// Package choices:
//   - `youtube-caption-extractor` → same package the website uses, so
//     transcript parity between the two surfaces is guaranteed.
//   - `minisearch` → zero-dep BM25 search in ~10 KB, works offline in
//     the popup, perfect for one-shot in-memory indexing per video.

import { getSubtitles } from "youtube-caption-extractor";
import MiniSearch from "minisearch";

export interface TranscriptSegment {
  /** Caption text for this segment. */
  text: string;
  /** Start offset in seconds. */
  start: number;
  /** Duration in seconds. */
  duration: number;
}

export interface TranscriptChunk {
  /** Zero-based chunk index — also doubles as the MiniSearch doc id. */
  id: number;
  /** Concatenated text of all segments in this chunk. */
  text: string;
  /** Start of the first segment in this chunk, in seconds. */
  start: number;
  /** End of the last segment in this chunk, in seconds. */
  end: number;
}

// Language fallbacks when the video's primary language isn't English
// (same list the website uses).
const LANG_FALLBACKS = ["en", "en-US", "en-GB", ""];

// In-memory caches keyed by videoId so switching tabs doesn't re-fetch
// or re-index. These live only for the popup lifetime, which is fine —
// chrome.storage would be overkill for transient retrieval state.
const segmentCache = new Map<string, TranscriptSegment[]>();
const chunkCache = new Map<string, TranscriptChunk[]>();
const indexCache = new Map<string, MiniSearch<TranscriptChunk>>();

/**
 * Fetch the full transcript (segment-level, with timings) for a video.
 * Uses the same `youtube-caption-extractor` the website uses, so we get
 * identical behavior and any caption fallbacks it already handles.
 */
export async function fetchTranscript(
  videoID: string
): Promise<TranscriptSegment[]> {
  const cached = segmentCache.get(videoID);
  if (cached) return cached;

  let lastError: unknown = null;
  for (const lang of LANG_FALLBACKS) {
    try {
      const raw = await getSubtitles({
        videoID,
        lang: lang || undefined,
      });
      if (raw.length > 0) {
        const segments: TranscriptSegment[] = raw.map((s) => ({
          text: s.text,
          start: Number(s.start) || 0,
          duration: Number(s.dur) || 0,
        }));
        segmentCache.set(videoID, segments);
        return segments;
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError) {
    throw new Error(
      `Could not fetch transcript for ${videoID}: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`
    );
  }
  throw new Error(`No captions available for ${videoID}`);
}

/**
 * Group segments into ~`targetChars`-sized chunks with ~`overlapChars`
 * of overlap, so a sentence that straddles a chunk boundary still
 * matches BM25 for both. 1000 chars ≈ 250 tokens, which keeps each
 * chunk comfortably retrievable and lets us fit 4–6 chunks in Nano's
 * context window.
 */
export function chunkSegments(
  segments: TranscriptSegment[],
  targetChars = 1000,
  overlapChars = 200
): TranscriptChunk[] {
  if (segments.length === 0) return [];

  const chunks: TranscriptChunk[] = [];
  let buf: TranscriptSegment[] = [];
  let bufLen = 0;
  let chunkId = 0;

  const flush = () => {
    if (buf.length === 0) return;
    const first = buf[0];
    const last = buf[buf.length - 1];
    chunks.push({
      id: chunkId++,
      text: buf.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim(),
      start: first.start,
      end: last.start + last.duration,
    });
  };

  for (const seg of segments) {
    buf.push(seg);
    bufLen += seg.text.length + 1;
    if (bufLen >= targetChars) {
      flush();
      // Build the overlap from the tail of the just-emitted chunk by
      // peeling segments off the end of `buf` until we hit `overlapChars`.
      const overlap: TranscriptSegment[] = [];
      let overlapLen = 0;
      for (let i = buf.length - 1; i >= 0 && overlapLen < overlapChars; i--) {
        overlap.unshift(buf[i]);
        overlapLen += buf[i].text.length + 1;
      }
      buf = overlap;
      bufLen = overlapLen;
    }
  }
  flush();
  return chunks;
}

/** Build a BM25 index over the transcript chunks for fast keyword retrieval. */
function buildIndex(chunks: TranscriptChunk[]): MiniSearch<TranscriptChunk> {
  const index = new MiniSearch<TranscriptChunk>({
    fields: ["text"],
    storeFields: ["id", "text", "start", "end"],
    searchOptions: {
      boost: { text: 1 },
      prefix: true,
      fuzzy: 0.2,
      combineWith: "AND",
    },
  });
  index.addAll(chunks);
  return index;
}

/**
 * Ensure the given video's transcript is fetched, chunked and indexed
 * (all cached). Returns the ready-to-search chunks + index.
 */
export async function prepareTranscript(videoId: string): Promise<{
  segments: TranscriptSegment[];
  chunks: TranscriptChunk[];
  index: MiniSearch<TranscriptChunk>;
}> {
  const segments = await fetchTranscript(videoId);
  let chunks = chunkCache.get(videoId);
  if (!chunks) {
    chunks = chunkSegments(segments);
    chunkCache.set(videoId, chunks);
  }
  let index = indexCache.get(videoId);
  if (!index) {
    index = buildIndex(chunks);
    indexCache.set(videoId, index);
  }
  return { segments, chunks, index };
}

/**
 * Retrieve the top-K most relevant transcript chunks for a user question.
 * Falls back to the first K chunks if BM25 finds no matches (better than
 * returning nothing — gives the model something to work with for vague
 * questions like "summarize this video").
 */
export function retrieveRelevantChunks(
  index: MiniSearch<TranscriptChunk>,
  chunks: TranscriptChunk[],
  query: string,
  topK = 5
): TranscriptChunk[] {
  if (!query.trim() || chunks.length === 0) {
    return chunks.slice(0, Math.min(topK, chunks.length));
  }
  const hits = index.search(query, { fuzzy: 0.2, prefix: true }).slice(0, topK);
  if (hits.length === 0) {
    // "Summarize this video" / "what is this about" — no keyword hits.
    // Return a spread: first, middle, last chunks so the model gets the
    // shape of the whole video even without a specific match.
    const first = chunks[0];
    const last = chunks[chunks.length - 1];
    const mid = chunks[Math.floor(chunks.length / 2)];
    const spread = [first, mid, last].filter(
      (c, i, a) => c && a.findIndex((x) => x.id === c.id) === i
    );
    return spread;
  }
  // Map MiniSearch results back to the original chunk objects (so we
  // keep the full fields even if `storeFields` ever changes).
  const byId = new Map(chunks.map((c) => [c.id, c]));
  return hits
    .map((h) => byId.get(h.id as number))
    .filter((c): c is TranscriptChunk => Boolean(c));
}

/**
 * Format a list of retrieved chunks into the Markdown block that we drop
 * into the system prompt. Each chunk gets a timestamp so the model can
 * cite specific moments in its answer.
 */
export function formatChunksForPrompt(chunks: TranscriptChunk[]): string {
  if (chunks.length === 0) return "";
  const lines = chunks.map((c) => {
    const start = formatSeconds(c.start);
    const end = formatSeconds(c.end);
    return `- [${start}–${end}] ${c.text}`;
  });
  return lines.join("\n");
}

function formatSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${mm}:${String(ss).padStart(2, "0")}`;
}
