/**
 * Firebase configuration for the hybrid AI market brief.
 *
 * NO real values are committed here. Fill them in from the Firebase console
 * (Project settings -> Your apps -> Web app) after creating the Firebase
 * project and running the AI Logic "Get started" workflow with the
 * Gemini Developer API backend. See README.md, "AI market brief
 * (BuildHybridAI 2026)" for the exact steps.
 *
 * Until these values are filled in, the brief feature shows itself as
 * "not configured" instead of failing — the rest of the site works.
 *
 * These values are public identifiers, not secrets — but they are left
 * empty on purpose so no project of the author's is ever committed
 * by accident.
 */
export const FIREBASE_CONFIG = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};

/**
 * Use the App Check debug provider while this is a demo/hackathon build.
 * The Firebase AI Logic guided setup enforces App Check; with this on, the
 * SDK prints a debug token in the browser console that must be registered
 * in the Firebase console (Security -> App Check -> Apps -> Manage debug
 * tokens). Debug tokens are accepted for hackathon submissions.
 */
export const APP_CHECK_DEBUG = true;

export function isFirebaseConfigured() {
  return Boolean(
    FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.appId,
  );
}
