/**
 * Firebase configuration for the hybrid AI market brief.
 *
 * Values below are the public client-side web config for the
 * crypto-glance-hybrid Firebase project, taken from the Firebase
 * console (Project settings -> Your apps -> Web app) after running
 * the AI Logic "Get started" workflow with the Gemini Developer API
 * backend. See README.md, "AI market brief (BuildHybridAI 2026)".
 *
 * If these values are ever cleared, the brief feature shows itself
 * as "not configured" instead of failing — the rest of the site works.
 *
 * These values are public identifiers, not secrets.
 */
export const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyDKzoL-w8o_h1vXz3Y1F86YJ_j3xKzJbok',
  authDomain: 'crypto-glance-hybrid.firebaseapp.com',
  projectId: 'crypto-glance-hybrid',
  storageBucket: 'crypto-glance-hybrid.firebasestorage.app',
  messagingSenderId: '780732548550',
  appId: '1:780732548550:web:690178274e0feb4409dec7',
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
