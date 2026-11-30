// Hybrid inference wrapper built on Firebase AI Logic.
//
// This is the single entry point for all AI calls in the StudyTube
// Chrome extension. It uses Firebase AI Logic's hybrid inference mode to
// automatically pick the best backend for each request:
//
//   - On Chrome Desktop where Gemini Nano 4 is available → runs on-device
//     (free, offline, private, low latency).
//   - Otherwise → falls back to the cloud Gemini Developer API backend,
//     also via Firebase AI Logic (no separate API key needed — App Check
//     is what authenticates the request).
//
// The caller never needs to know which one is being used. Each result is
// annotated with `source: 'on-device' | 'cloud'` so the UI can show a
// badge explaining to the user where their answer came from.

import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  ThinkingLevel,
  type AI,
  type GenerativeModel,
} from "firebase/ai";
import { firebaseApp } from "./config";
import { initializeExtensionAppCheck } from "./appCheck";

export type InferenceMode =
  | "prefer_on_device"
  | "only_on_device"
  | "only_in_cloud";

export type InferenceSource = "on-device" | "cloud" | "unknown";

/**
 * Tri-state availability of Chrome's on-device language model:
 *   - "available": Gemini Nano is downloaded and ready to use NOW.
 *   - "downloadable": The API exists but the model binary isn't on disk
 *     yet. Chrome will start downloading (~1.5 GB) the first time anything
 *     calls `LanguageModel.create()`, which can take several minutes. The
 *     call will HANG until the download completes — so we should NOT use
 *     `prefer_on_device` while in this state; fall back to cloud instead.
 *   - "downloading": Download is actively in progress. Same caveat.
 *   - "unavailable": Not supported in this Chrome build. Always use cloud.
 */
export type OnDeviceAvailability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

// Lazy singleton for the AI service.
let aiService: AI | null = null;
function getAiService(): AI {
  if (aiService) return aiService;
  // App Check MUST be initialized before any AI Logic call.
  initializeExtensionAppCheck();
  aiService = getAI(firebaseApp, { backend: new GoogleAIBackend() });
  return aiService;
}

interface BuildHybridModelOpts {
  systemInstruction?: string;
  cloudModel?: string;
  mode?: InferenceMode;
  /**
   * BCP-47 language code for the response. Chrome's Prompt API (Gemini Nano)
   * now REQUIRES this — if omitted, `LanguageModel.create()` logs
   *   "No output language was specified in a LanguageModel API request..."
   * and refuses to generate, which was why "hello" produced nothing.
   * Supported: de, en, es, fr, ja.
   */
  outputLanguage?: "de" | "en" | "es" | "fr" | "ja";
}

/**
 * Build a hybrid generative model instance.
 * The returned `model` has the normal Firebase AI Logic methods
 * (`generateContent`, `generateContentStream`, `startChat`).
 */
export function buildHybridModel({
  systemInstruction,
  // Model selection rationale (keep in sync with the Next.js + Android
  // apps — all three surfaces MUST point at the same model or users
  // get wildly different latency between devices):
  //   - `gemini-2.5-flash` → 404 "no longer available to new users".
  //   - `gemini-3.8-flash` → works but ALWAYS thinks. `thinkingBudget: 0`
  //     is silently ignored on Gemini 3.x (the config knob only existed
  //     for 2.x), so replies run 1–4 minutes on the Spark tier.
  //   - `gemini-3.5-flash-lite` → fastest 3.x variant, defaults to
  //     `MINIMAL` thinking level, routinely returns in 2–5 seconds for
  //     the kind of short study-assistant turns we do here.
  // Pair it with `thinkingLevel: LOW` (set below in `inCloudParams`)
  // so we get consistent fast replies even if Google tweaks the
  // model's default thinking behavior later.
  cloudModel = "gemini-3.5-flash-lite",
  mode = "prefer_on_device",
  outputLanguage = "en",
}: BuildHybridModelOpts = {}): { model: GenerativeModel; mode: InferenceMode } {
  const ai = getAiService();

  // The Firebase AI Logic SDK expects `onDeviceParams.createOptions` —
  // NOT `onDeviceParams` directly. The SDK literally does
  //   const options = { ...this.onDeviceParams.createOptions };
  // then passes those options to `LanguageModel.create()`. Anything we
  // put at the top level of `onDeviceParams` (like `initialPrompts` or
  // `expectedOutputs`) is silently dropped before it reaches Chrome,
  // which is exactly why the "No output language was specified" warning
  // kept firing even after we added the field.
  //
  // See: node_modules/@firebase/ai/dist/index.cjs.js, ChromeAdapterImpl
  // constructor and `downloadIfAvailable()`.
  const createOptions: Record<string, unknown> = {
    expectedOutputs: [{ type: "text", languages: [outputLanguage] }],
  };
  if (systemInstruction) {
    // The system prompt for on-device goes in as an `initialPrompts` entry
    // with role "system".
    createOptions.initialPrompts = [
      { role: "system", content: systemInstruction },
    ];
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const model = getGenerativeModel(ai as any, {
    mode,
    inCloudParams: {
      model: cloudModel,
      ...(systemInstruction ? { systemInstruction } : {}),
      generationConfig: {
        // CRITICAL: Gemini 3.x+ models have "thinking" mode on by default
        // and the old `thinkingBudget: 0` knob is a NO-OP on them — the
        // API just silently ignores it and keeps burning 1000s of tokens
        // on internal chain-of-thought before emitting a single reply
        // token (observed as 1–4 min p95 latency in the Firebase AI
        // Logic monitoring dashboard). The current SDK exposes a
        // typed `thinkingLevel` preset instead; `LOW` is the fastest
        // level that every Gemini 3.x model supports (`MINIMAL` is
        // lite-only, so `LOW` keeps us portable if we ever swap models).
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    },
    onDeviceParams: {
      createOptions,
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  return { model, mode };
}

interface HybridGenerateOpts {
  prompt: string;
  systemInstruction?: string;
  cloudModel?: string;
  mode?: InferenceMode;
}

/**
 * One-shot generate. Returns the response text plus the inferred source.
 */
export async function hybridGenerate({
  prompt,
  systemInstruction,
  // Kept in sync with `buildHybridModel`'s default — see rationale there.
  cloudModel = "gemini-3.5-flash-lite",
  mode = "prefer_on_device",
}: HybridGenerateOpts): Promise<{ text: string; source: InferenceSource }> {
  const { model } = buildHybridModel({ systemInstruction, cloudModel, mode });
  const result = await model.generateContent(prompt);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const text = (result as any)?.response?.text?.() ?? "";
  const source = inferSource(result, mode);
  return { text, source };
}

interface HybridStreamOpts extends HybridGenerateOpts {
  history?: string[];
  onChunk?: (chunk: string, source: InferenceSource) => void;
  /**
   * Abort the in-flight stream. When this signal is aborted the generator
   * breaks out of the iteration loop cleanly and resolves with whatever
   * text has been produced so far.
   */
  signal?: AbortSignal;
}

/**
 * Streaming variant. Yields chunks via `onChunk` as they arrive and
 * returns the full concatenated text + the inferred source when done.
 */
export async function hybridGenerateStream({
  prompt,
  history = [],
  systemInstruction,
  // Kept in sync with `buildHybridModel`'s default — see rationale there.
  cloudModel = "gemini-3.5-flash-lite",
  mode = "prefer_on_device",
  onChunk,
  signal,
}: HybridStreamOpts): Promise<{ text: string; source: InferenceSource }> {
  const startedAt = Date.now();
  console.info("[hybridAI] stream request — mode:", mode, "prompt len:", prompt.length);
  const { model } = buildHybridModel({ systemInstruction, cloudModel, mode });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chat = (model as any).startChat({
    history: history.map((message, index) => ({
      role: index % 2 === 0 ? "user" : "model",
      parts: [{ text: message }],
    })),
    // Re-pass generationConfig here in addition to on the model, because
    // some SDK versions don't propagate model-level generationConfig into
    // the chat session. `thinkingLevel: LOW` is what takes replies from
    // 2+ minutes down to ~2 seconds on Gemini 3.x; losing it here means
    // the chat path reverts to the model's default (`MEDIUM`/`HIGH`) and
    // user turns start hanging for minutes again.
    generationConfig: {
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });

  let result: any;
  try {
    console.info("[hybridAI] calling sendMessageStream…");
    // 60s timeout. `gemini-3.5-flash-lite` with `thinkingLevel: LOW`
    // reliably streams the first chunk in under 10s; anything past a
    // minute almost always means the SDK is stuck on App Check or an
    // auth issue (not actually "the model is thinking"). Fail fast and
    // surface the error instead of letting the "Thinking…" spinner
    // sit for five minutes before timing out.
    result = await withTimeout(
      chat.sendMessageStream(prompt),
      60_000,
      "sendMessageStream"
    );
    console.info(
      "[hybridAI] sendMessageStream returned after",
      Date.now() - startedAt,
      "ms"
    );
  } catch (err) {
    console.error("[hybridAI] sendMessageStream threw — mode:", mode, err);
    throw err;
  }

  let fullText = "";
  let source: InferenceSource | null = null;
  let chunkCount = 0;

  try {
    // Hard per-chunk timeout: if the stream stalls mid-way we bail
    // instead of hanging the "Thinking…" bubble forever. 60s is more
    // than generous for a `gemini-3.5-flash-lite` chunk — the fastest
    // observed turnaround is ~200ms; the slowest full response under
    // normal network conditions is ~15s.
    for await (const chunk of iterateWithTimeout(result.stream, 60_000)) {
      // User-requested cancellation (stop button). Break out and return
      // whatever text we've accumulated — no error, no empty bubble.
      if (signal?.aborted) {
        console.info("[hybridAI] stream aborted by caller after", chunkCount, "chunks");
        break;
      }
      chunkCount++;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chunkText = (chunk as any)?.text?.() ?? "";
      if (!source) source = inferSource(chunk, mode);
      if (chunkText) {
        fullText += chunkText;
        if (onChunk && source) onChunk(chunkText, source);
      }
    }
  } catch (err) {
    console.error(
      "[hybridAI] stream iteration threw after",
      chunkCount,
      "chunks /",
      Date.now() - startedAt,
      "ms — source so far:",
      source,
      err
    );
    throw err;
  }

  console.info(
    "[hybridAI] stream done —",
    chunkCount,
    "chunks,",
    fullText.length,
    "chars, source:",
    source,
    "elapsed:",
    Date.now() - startedAt,
    "ms"
  );
  return { text: fullText, source: source ?? inferSource(null, mode) };
}

/** Reject if the promise doesn't settle within `ms` milliseconds. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`[hybridAI] ${label} timed out after ${ms}ms`)),
      ms
    );
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Wrap an async iterable so each `next()` has a hard deadline.
 * Prevents indefinite hangs when an upstream stream stalls mid-flight.
 */
async function* iterateWithTimeout<T>(
  stream: AsyncIterable<T>,
  perChunkMs: number
): AsyncGenerator<T> {
  const iter = (stream as any)[Symbol.asyncIterator]();
  while (true) {
    const { value, done } = await withTimeout(
      iter.next() as Promise<{ value: T; done: boolean }>,
      perChunkMs,
      "stream.next"
    );
    if (done) return;
    yield value;
  }
}

/**
 * Best-effort inference of which backend served a response.
 * Firebase AI Logic is evolving quickly; different SDK versions put this
 * field in slightly different places. We check the usual suspects and
 * fall back to mapping the requested mode.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function inferSource(result: any, mode: InferenceMode): InferenceSource {
  if (!result) {
    if (mode === "only_on_device") return "on-device";
    if (mode === "only_in_cloud") return "cloud";
    return "unknown";
  }
  const candidates = [
    result?.response?.inferenceSource,
    result?.response?.backend,
    result?.inferenceSource,
    result?.backend,
  ].filter(Boolean);
  const raw = candidates[0];
  if (raw) {
    const s = String(raw).toLowerCase();
    if (s.includes("device") || s.includes("local") || s.includes("nano")) {
      return "on-device";
    }
    if (s.includes("cloud") || s.includes("vertex") || s.includes("google")) {
      return "cloud";
    }
  }
  if (mode === "only_on_device") return "on-device";
  if (mode === "only_in_cloud") return "cloud";
  return "unknown";
}

/**
 * Legacy boolean convenience — returns true for any state other than
 * "unavailable". Prefer `getOnDeviceAvailability()` instead so you can
 * distinguish "ready right now" from "will hang while downloading".
 */
export async function isOnDeviceAvailable(): Promise<boolean> {
  const s = await getOnDeviceAvailability();
  return s !== "unavailable";
}

/**
 * Get Chrome's full tri-state (actually four-state) availability for
 * on-device Gemini Nano. See `OnDeviceAvailability` docs for what each
 * value means and why "downloadable" matters.
 *
 * Must pass `expectedOutputs` to avoid the Chrome console warning
 * "No output language was specified in a LanguageModel API request".
 */
export async function getOnDeviceAvailability(): Promise<OnDeviceAvailability> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const languageModel = (window as any)?.LanguageModel;
    if (!languageModel?.availability) return "unavailable";
    const raw: string = await languageModel.availability({
      expectedOutputs: [{ type: "text", languages: ["en"] }],
    });
    console.info("[hybridAI] on-device availability:", raw);
    if (
      raw === "available" ||
      raw === "downloadable" ||
      raw === "downloading" ||
      raw === "unavailable"
    ) {
      return raw;
    }
    return "unavailable";
  } catch (err) {
    console.warn("[hybridAI] availability check threw:", err);
    return "unavailable";
  }
}

/**
 * Pick the inference mode to actually use given the user's preference
 * and the real on-device state. This prevents the "still thinking"
 * hang where `prefer_on_device` sits waiting for a multi-minute Nano
 * download — we fall back to cloud in that case so the user gets an
 * answer immediately, then the on-device model is ready for next time.
 */
export function chooseEffectiveMode(
  userMode: InferenceMode,
  availability: OnDeviceAvailability
): InferenceMode {
  if (userMode === "only_in_cloud") return "only_in_cloud";
  if (userMode === "only_on_device") return "only_on_device";
  // prefer_on_device: only pick on-device if the model is actually ready.
  // Anything else routes to cloud so we don't block on a download.
  if (availability === "available") return "prefer_on_device";
  return "only_in_cloud";
}

/**
 * Trigger the download of Gemini Nano on-device model. Calls Chrome's
 * `LanguageModel.create()` under the hood via the Firebase AI Logic SDK,
 * which streams progress via `onProgress` (0 to 1).
 *
 * Resolves once the model is fully downloaded and ready to use.
 * Throws if the Prompt API isn't available in this browser build.
 *
 * Idempotent: calling this when the model is already available is a no-op.
 */
export async function downloadOnDeviceModel(
  onProgress: (fraction: number) => void
): Promise<void> {
  const current = await getOnDeviceAvailability();
  if (current === "available") {
    onProgress(1);
    return;
  }
  if (current === "unavailable") {
    throw new Error(
      "On-device model is not available in this Chrome build. " +
        "You need Chrome 128+ with the Prompt API flag enabled."
    );
  }

  // Build a model in on-device-only mode. The SDK uses this to figure out
  // which Chrome LanguageModel instance to spin up.
  const { model } = buildHybridModel({ mode: "only_on_device" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (model as any).initializeDeviceModel((progressValue: number) => {
    // `progressValue` is a fraction between 0 and 1.
    onProgress(progressValue);
  });
}
