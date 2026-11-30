import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./chrome-extension/global.css";
import Popup from "./chrome-extension/popup";
import { GoogleAuthProvider } from "./chrome-extension/popup/hooks/google-auth-context";

// Firebase bootstrap. Importing these triggers Firebase app initialization,
// App Check registration (with the debug-token provider), and kicks off
// an anonymous sign-in so Firestore / AI Logic calls have an auth context.
// All three are safe to call repeatedly; they self-guard against double init.
import { firebaseApp } from "./chrome-extension/firebase/config";
import { initializeExtensionAppCheck } from "./chrome-extension/firebase/appCheck";
import { ensureAnonymousSignIn } from "./chrome-extension/firebase/auth";

initializeExtensionAppCheck();
ensureAnonymousSignIn().catch((err) => {
  console.warn("[Firebase] anonymous sign-in failed:", err);
});
console.info("[Firebase] bootstrapped for project:", firebaseApp.options.projectId);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="bg-white w-[400px] h-[600px]">
      <GoogleAuthProvider>
        <Popup />
      </GoogleAuthProvider>
    </div>
  </StrictMode>
);
