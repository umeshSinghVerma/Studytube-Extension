# StudyTube — Chrome Extension

Capture annotated screenshots from any YouTube video, chat with the
transcript using on-device + cloud Gemini, and export beautiful
study-notes PDFs. All three surfaces (this extension, the
[companion web app](../Studytube), and the companion Android app) share
the same Firebase project, so a note you capture in the extension
appears in the web and mobile apps automatically.

Built for the **#BuildHybridAI 2026** hackathon (Firebase-sponsored).

## Features

- **Snapshot button** overlaid on the YouTube player — one click
  grabs the current frame + timestamp and opens a note card.
- **Hybrid AI chat** — Gemini Nano (on-device, Chrome Prompt API)
  when available, falling back to Firebase AI Logic cloud Gemini.
  Each reply is badged with its origin (`on-device` / `cloud`).
- **Transcript RAG** — BM25 retrieves the 6 most relevant transcript
  chunks for each question so the model has grounded context even
  inside Nano's tiny ~6k-token window.
- **Rich PDF export** — cover page, contents overview, one page per
  snapshot with hero image + progress bar + note card, and a review
  worksheet with spaced-repetition checkboxes. Layout matches the
  website + Android app 1:1.
- **Auto-sync** — captured notes stream into Firestore in the
  background with an offline-tolerant retry queue.

## Install for local development

```bash
npm install
npm run build
```

Then load the extension in Chrome:

1. Open `chrome://extensions/`
2. Toggle **Developer mode** (top-right)
3. Click **Load unpacked**
4. Select the `dist/` folder

Open any YouTube video and look for the snapshot button on the
player's control bar. Click the extension icon to open the popup
and chat / export.

## Firebase setup

The extension talks to Firebase project `study-kit-8184c` out of the
box — this is the author's hackathon project. If you fork and want
to run against your own Firebase project, you need to:

1. Create a Firebase project at <https://console.firebase.google.com>.
2. In **Project settings → General → Your apps → Web app**, copy the
   config object and paste the values into
   [`src/chrome-extension/firebase/config.ts`](src/chrome-extension/firebase/config.ts).
3. Enable **Authentication → Sign-in method → Google**.
4. Enable **Firestore** and deploy the rules from
   [`firestore.rules`](firestore.rules) (via `firebase deploy --only firestore:rules`
   if you have the Firebase CLI, or paste them in the console).
5. Enable **App Check** and register a debug token (any UUID). Set it
   via a local `.env`:
   ```bash
   cp .env.example .env
   # edit .env and set VITE_APPCHECK_DEBUG_TOKEN=<your-uuid>
   npm run build
   ```
   See [`src/chrome-extension/firebase/appCheck.ts`](src/chrome-extension/firebase/appCheck.ts)
   for why debug mode (not reCAPTCHA Enterprise) is required in the
   MV3 popup context.
6. Enable **Firebase AI Logic** with the Gemini Developer API backend.

## Google OAuth setup

The sign-in flow uses Google OAuth 2.0 authorization-code + PKCE
(no client secret). To use your own OAuth client:

1. **Google Cloud Console → APIs & Services → Credentials** →
   **Create credentials → OAuth client ID → Web application**.
2. Add the authorized redirect URI:
   `https://<YOUR_EXTENSION_ID>.chromiumapp.org/`
   (the extension ID is printed to the background worker console
   on first load).
3. Set the client ID in your local `.env`:
   ```
   VITE_GOOGLE_OAUTH_CLIENT_ID=your-client-id.apps.googleusercontent.com
   ```
4. Rebuild: `npm run build`.

## Project structure

```
src/
├── chrome-extension/
│   ├── background.ts         — MV3 service worker (OAuth, autosync)
│   ├── content.ts            — YouTube overlay (snapshot button)
│   ├── manifest.json
│   ├── firebase/             — Firebase AI Logic + App Check + Auth
│   ├── lib/                  — autosync, transcript RAG, storage
│   └── popup/                — React popup UI
│       ├── components/       — PDF generator, hybrid chat, etc.
│       ├── hooks/            — Auth contexts
│       └── lib/              — Mock data, helpers
├── main.tsx                  — Popup entry point
└── logo.png
```

## Security notes

Everything in this repo is safe to publish publicly:

- `apiKey` in [`firebase/config.ts`](src/chrome-extension/firebase/config.ts)
  is a **Firebase Web API key**, which is a public identifier, not a
  secret. See [Firebase docs](https://firebase.google.com/docs/projects/api-keys).
  Access control comes from Firestore rules + App Check, not from
  hiding the key.
- The hardcoded Google OAuth **client ID** is public by the OAuth spec
  — only `client_secret` is secret, and the PKCE flow we use has no
  client_secret.
- The App Check debug token is scoped to this specific Firebase
  project and can be rotated via `.env` without code changes. See
  [`appCheck.ts`](src/chrome-extension/firebase/appCheck.ts) for the
  full rationale.
- `.env`, `dist/`, `*.tsbuildinfo`, service-account JSONs, and
  private keys are all gitignored — see [`.gitignore`](.gitignore).

If you fork and point at your own Firebase project, see the Firebase
setup section above for how to swap in your own credentials.

## Companion surfaces

- **Web app** — `../Studytube` (Next.js)
- **Android app** — `../StudyTube-App` (Kotlin + Jetpack Compose)

All three write to the same Firestore collection (`notes`), so a note
captured on your phone shows up on the web and vice versa.
