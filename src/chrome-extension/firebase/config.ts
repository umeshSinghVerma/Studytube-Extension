// Firebase project configuration for the StudyTube Chrome extension.
// This is the single source of truth for the Firebase app instance.
// Reuses the same project (`study-kit-8184c`) that the companion web app
// uses — so App Check, Firestore, and Auth are all consistent across
// the extension and the website.
//
// NOTE on secrecy: the `apiKey` is a public Firebase project identifier,
// not a secret. App Check (see ./appCheck.ts) is what actually protects
// access to Firebase services from unauthorized callers.
// https://firebase.google.com/docs/projects/api-keys

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";

export const firebaseConfig = {
  apiKey: "AIzaSyCM8TwhGbo154BMBN5Hs2Yx51-YiQ3w1qc",
  authDomain: "study-kit-8184c.firebaseapp.com",
  projectId: "study-kit-8184c",
  storageBucket: "study-kit-8184c.firebasestorage.app",
  messagingSenderId: "322003246558",
  appId: "1:322003246558:web:2ef4b51f4b57a269e8d14f",
} as const;

// `getApps()` guards against the "Firebase App named '[DEFAULT]' already
// exists" error when hot-reloading in Vite dev.
export const firebaseApp: FirebaseApp = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);
