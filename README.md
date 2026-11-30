# 🧩 StudyTube — Chrome Extension

<div align="center">

**The Chrome extension surface of the StudyTube hybrid-AI study suite.**
Built for the [`#BuildHybridAI 2026`](https://devpost.com/) hackathon.

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-live-4285F4?style=for-the-badge&logo=google-chrome)](https://chrome.google.com/webstore)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-orange?style=for-the-badge&logo=google-chrome)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Firebase](https://img.shields.io/badge/Firebase_AI_Logic-orange?style=for-the-badge&logo=firebase)](https://firebase.google.com/docs/ai-logic)
[![Gemini Nano](https://img.shields.io/badge/Gemini_Nano-on--device-4285F4?style=for-the-badge&logo=google-chrome)](https://developer.chrome.com/docs/ai/prompt-api)

<em>One-click YouTube snapshots, on-device AI chat, and rich PDF study guides — right from the player.</em>

</div>

---

## 🧩 Three surfaces, one brain

StudyTube lives wherever you learn. All three surfaces share the same
Firebase backend (project `study-kit-8184c`) — sign in once, your notes
follow you across devices.

| Surface | What it does | Repo |
|---|---|---|
| 🌐 **Web app** | Full-screen study mode: side-by-side player + notes + AI chat + PDF export | [`Studytube`](../Studytube) |
| 🧩 **Chrome extension** (this repo) | Quick capture button inside YouTube, floating note panel, on-device Gemini Nano chat | `./Studytube-Extension` |
| 📱 **Android app** | Share a video from any app → watch + capture + hybrid AI chat → export PDF | [`StudyTube-App`](../StudyTube-App) |

---

## 🚀 Features

- 📸 **Snapshot button** overlaid on the YouTube player — one click grabs
  the current frame + timestamp and opens a note card
- 🤖 **Hybrid AI chat** — Gemini Nano (on-device, Chrome Prompt API) when
  available, falling back to Firebase AI Logic cloud Gemini. Each reply
  is badged with its origin (`on-device` / `cloud`)
- 🧠 **Transcript RAG** — BM25 retrieves the 6 most relevant transcript
  chunks for each question so the model has grounded context even inside
  Nano's tiny ~6k-token window
- 📄 **Rich PDF export** — cover page, contents overview, one page per
  snapshot with hero image + progress bar + note card, and a review
  worksheet with spaced-repetition checkboxes. Layout matches the web +
  Android surfaces 1:1
- ☁️ **Auto-sync** — captured notes stream into Firestore in the background
  with an offline-tolerant retry queue
- 🌐 **Website transcript bridge** — the extension exposes a
  `postMessage` API that the StudyTube web app uses to fetch transcripts
  from YouTube (which actively blocks Vercel's datacenter IPs — the
  extension runs on the user's residential IP, so it can fetch them
  successfully)

---

## 🧠 Hybrid AI architecture (the hackathon story)

Every AI request goes through
[`src/chrome-extension/firebase/ai.ts`](src/chrome-extension/firebase/ai.ts),
which routes between:

```
     ┌─────────────────────────────────────┐
     │  User action: "summarize @note1"    │
     └───────────────┬─────────────────────┘
                     │
                     ▼
      ┌────────────────────────────┐
      │   buildHybridModel()       │
      │   (firebase/ai.ts)         │
      └────────┬───────────────────┘
               │
  ┌────────────┴────────────┐
  ▼                         ▼
┌───────────────────┐  ┌──────────────────────┐
│ Chrome Prompt API │  │ Firebase AI Logic    │
│ Gemini Nano       │  │ Google AI backend    │
│ ON-DEVICE         │  │ CLOUD                │
│ (free, offline,   │  │ (App Check–gated,    │
│  private, instant)│  │  free tier)          │
└─────────┬─────────┘  └──────────┬───────────┘
          │                        │
          ▼                        ▼
    source: 'on-device'      source: 'cloud'
                     ╲      ╱
                      ╲    ╱
                       ▼  ▼
              ┌─────────────────┐
              │   UI badge      │
              │ "answered by X" │
              └─────────────────┘
```

**Why this matters**: on Chrome 128+ with hardware support, your AI
answers never leave your browser. On everything else, the cloud fallback
is seamless — the user never sees an error, just a different badge.

---

## 📺 Demo

> 💡 **Recording placeholder** — drop your GIF/screenshot asset URLs
> below to replace the placeholders. GitHub converts dropped MP4s/GIFs
> into attachment URLs when you paste them into the issue tracker.

### Snapshot button inside YouTube

<table>
  <tr>
    <td align="center">
      <img src="https://via.placeholder.com/700x400?text=StudyTube+snapshot+button+on+YouTube+player" width="100%"/>
      <br/><em>One-click capture — current frame + timestamp, all in one shot.</em>
    </td>
  </tr>
</table>

### Popup: notes panel + hybrid-AI chat

<table>
  <tr>
    <td align="center" width="50%">
      <img src="https://via.placeholder.com/500x600?text=Popup+notes+panel" width="100%"/>
      <br/><em>All your captures, timestamped, with inline notes.</em>
    </td>
    <td align="center" width="50%">
      <img src="https://via.placeholder.com/500x600?text=Hybrid+AI+chat+with+%40note1" width="100%"/>
      <br/><em>Chat grounded in your notes — badge shows on-device or cloud.</em>
    </td>
  </tr>
</table>

### PDF export

<table>
  <tr>
    <td align="center">
      <img src="https://via.placeholder.com/700x400?text=PDF+study+guide+export" width="100%"/>
      <br/><em>Cover + contents + one page per snapshot + spaced-rep review sheet.</em>
    </td>
  </tr>
</table>

### 🎥 Full walkthrough video

> **TODO**: Drop a 60–90s screen recording here — link to Loom / YouTube /
> GitHub video attachment.

---

## 📦 Install from the Chrome Web Store

Easiest option — [**Install StudyTube from the Chrome Web Store**](https://chrome.google.com/webstore).

That's it. Open any YouTube video, look for the snapshot button on the
player's control bar, and start capturing.

---

## 🛠 Install for local development

```bash
git clone <this-repo>
cd Studytube-Extension

# 1. Install deps
npm install

# 2. (Optional) Env overrides — the defaults work out of the box
cp .env.example .env
# edit .env, see "Environment variables" below

# 3. Build
npm run build

# 4. Load in Chrome:
#    chrome://extensions/ → Developer mode → "Load unpacked" → select dist/
```

Open any YouTube video and look for the snapshot button on the player's
control bar. Click the extension icon to open the popup for chat +
export.

### Package for the Chrome Web Store

```bash
npm run build
cd dist && zip -qr ../studytube-v$(node -p "require('../src/chrome-extension/manifest.json').version").zip . -x "*.DS_Store"
```

Upload the resulting `studytube-vX.X.zip` to the
[Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## ⚙️ Firebase setup (for forks)

The extension talks to Firebase project `study-kit-8184c` out of the
box — this is the author's hackathon project. If you fork and want to
run against your own Firebase project:

1. Create a Firebase project at [console.firebase.google.com](https://console.firebase.google.com)
2. **Project settings → General → Your apps → Web app** → copy the config
   object → paste values into your `.env` as `VITE_FIREBASE_*` overrides
3. Enable **Authentication → Sign-in method → Google**
4. Enable **Firestore** and deploy rules from [`firestore.rules`](firestore.rules)
5. Enable **App Check** and register a debug token (any UUID):
   ```bash
   cp .env.example .env
   # edit .env and set VITE_APPCHECK_DEBUG_TOKEN=<your-uuid>
   npm run build
   ```
   See [`src/chrome-extension/firebase/appCheck.ts`](src/chrome-extension/firebase/appCheck.ts)
   for why debug mode (not reCAPTCHA Enterprise) is required in the MV3
   popup context
6. Enable **Firebase AI Logic** with the Google AI (Gemini Developer API)
   backend

### Google OAuth setup

The sign-in flow uses Google OAuth 2.0 authorization-code + PKCE (no
client secret). To use your own OAuth client:

1. [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials)
   → **Create credentials → OAuth client ID → Web application**
2. Add the authorized redirect URI:
   `https://<YOUR_EXTENSION_ID>.chromiumapp.org/`
   (the extension ID is printed to the background worker console on first
   load, or shown at `chrome://extensions/`)
3. Set the client ID in your local `.env`:
   ```
   VITE_GOOGLE_OAUTH_CLIENT_ID=your-client-id.apps.googleusercontent.com
   ```
4. Rebuild: `npm run build`

---

## 🧰 Tech stack

| Layer | Tech |
|---|---|
| Framework | Vite + React 18 + TypeScript |
| Extension API | [Chrome Manifest V3](https://developer.chrome.com/docs/extensions/mv3/intro/) (service worker + content scripts + popup) |
| UI | Tailwind CSS + [shadcn/ui](https://ui.shadcn.com) + Radix primitives |
| AI (on-device) | [Chrome Prompt API](https://developer.chrome.com/docs/ai/prompt-api) — Gemini Nano via `LanguageModel` |
| AI (cloud) | [Firebase AI Logic](https://firebase.google.com/docs/ai-logic) with Google AI backend |
| Auth | Google OAuth 2.0 PKCE flow → Firebase Auth via `signInWithCredential` |
| Attestation | Firebase App Check (pinned debug token per hackathon rules) |
| DB | Firestore (notes, captures, playlists) |
| PDF | [`@react-pdf/renderer`](https://react-pdf.org) |
| Transcripts | `youtube-caption-extractor` (runs with user's residential IP — not blocked by YouTube) |
| Search / RAG | [`minisearch`](https://github.com/lucaong/minisearch) (zero-dep BM25) |

---

## ⚙️ Environment variables

Every value has a safe default baked in — you only need to override if
you're pointing at your own Firebase project. See [`.env.example`](./.env.example)
for the full documented list.

| Key | What |
|---|---|
| `VITE_DB_BACKEND` | `firebase` (default) or `supabase` |
| `VITE_APPCHECK_DEBUG_TOKEN` | Your own App Check debug token (register at Firebase Console → App Check) |
| `VITE_GOOGLE_OAUTH_CLIENT_ID` | Google OAuth Web client ID for sign-in |
| `VITE_WEBSITE_URL` | Base URL of the companion web app (the "expand" button opens `{URL}/dashboard/learn?v=…`) |
| `VITE_SUPABASE_*` | Only if `VITE_DB_BACKEND=supabase` |

---

## 🔒 Security notes

Everything in this repo is **safe to publish publicly**:

- 🔑 `apiKey` in [`firebase/config.ts`](src/chrome-extension/firebase/config.ts)
  is a **Firebase Web API key** — a public identifier per
  [Firebase docs](https://firebase.google.com/docs/projects/api-keys), not
  a secret. Access control comes from Firestore rules + App Check, not
  from hiding the key
- 🪪 The hardcoded Google OAuth **client ID** is public by the OAuth spec
  — only `client_secret` is secret, and the PKCE flow has no client_secret
- 🎫 The App Check debug token is scoped to this specific Firebase project
  and can be rotated via `.env` without code changes. See
  [`appCheck.ts`](src/chrome-extension/firebase/appCheck.ts) for the full
  rationale
- 🚫 `.env`, `dist/`, `*.tsbuildinfo`, service-account JSONs, and private
  keys are all gitignored — see [`.gitignore`](.gitignore)

If you fork and point at your own Firebase project, see the Firebase
setup section for how to swap in your own credentials.

---

## 📂 Project structure

```
src/chrome-extension/
├── background.ts              — MV3 service worker (OAuth, autosync, transcript proxy)
├── content.ts                 — YouTube overlay (snapshot button on player)
├── website-bridge.ts          — Runs on StudyTube web app, proxies transcript requests (NEW!)
├── manifest.json
├── firebase/
│   ├── config.ts              — Firebase project config (env-overridable)
│   ├── ai.ts                  — Hybrid AI wrapper (THE CORE FILE)
│   ├── appCheck.ts            — Debug-token App Check init
│   ├── auth.ts                — Firebase Auth singleton with persistence
│   └── googleAuth.ts          — Google Sign-In via chrome.identity.launchWebAuthFlow
├── lib/
│   ├── autoSync.ts            — Background Firestore sync with retry queue
│   ├── transcript.ts          — Fetch + chunk + BM25 index for RAG
│   └── storage.ts             — chrome.storage helpers
└── popup/
    ├── components/
    │   ├── pdf-generator.tsx  — React-PDF layout (matches web + Android)
    │   ├── hybrid-chat.tsx    — Chat UI with source badges
    │   └── ui/                — shadcn components
    ├── hooks/                 — Auth context, note cache, etc.
    └── index.tsx              — Popup entry point
```

---

## ⚡ Challenges We Ran Into

- 🔐 **MV3 popup + OAuth death** — Chrome tears down the popup the
  moment the OAuth window takes focus. Solution: run `launchWebAuthFlow`
  in the service worker and park tokens in `chrome.storage.session` for
  the next popup open to consume
- 🚫 **Chrome's "Only one web auth flow" error** — happens when users
  double-click sign-in because the popup state is lost on close. Added
  in-flight dedup at the service-worker level
- 🧠 **~6k token Nano context** — can't dump a 30-min transcript. Built a
  BM25 RAG pipeline (`lib/transcript.ts`) that retrieves 6 relevant
  chunks per question
- 🎨 **PDF layout parity** — had to reimplement the exact same `@react-pdf`
  layout as the web app so exports look identical across surfaces

## 🎉 Accomplishments We're Proud Of

- 🧩 Three-surface Firebase backend — a note captured in the extension
  shows up on the web and Android apps automatically
- 🤖 Transparent hybrid inference that gracefully falls back to cloud
  when Nano isn't available — users just see a tiny badge, nothing else
  changes
- 📄 Interactive clickable-timestamp PDFs that genuinely make revision
  faster
- 🌐 Postmessage transcript bridge that lets the Vercel-hosted web app
  use the extension as a residential-IP proxy to YouTube — no paid APIs
  needed

---

## 🎬 For hackathon judges

See the shared demo guide: **[`../Studytube/DEMO.md`](../Studytube/DEMO.md)**
— contains the pitch, 2-minute demo script, judging talking points, and
recording checklist.

---

## 📄 License

Hackathon entry — all rights reserved during judging. Post-hackathon
licensing to be determined.

---

<div align="center">

**Built with ❤️ for students who learn from YouTube.**

[🌐 Web app](../Studytube) ·
[📱 Android app](../StudyTube-App) ·
[🧩 Chrome Web Store](https://chrome.google.com/webstore)

</div>
