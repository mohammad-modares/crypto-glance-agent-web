/**
 * Crypto Glance Agent Web — hybrid inference via Firebase AI Logic.
 *
 * One call, two engines: `InferenceMode.PREFER_ON_DEVICE` runs the brief
 * on Gemini Nano in Chrome when the on-device model is available, and
 * falls back to a cloud Gemini model (gemini-3.5-flash-lite) when it is
 * not. The SDK reports where each response actually ran
 * (`response.inferenceSource`: 'ON_DEVICE' | 'IN_CLOUD') and the UI shows
 * that value verbatim — the path is never guessed.
 *
 * All AI inference in this app goes through Firebase AI Logic. The raw
 * Chrome Prompt API is never called for inference.
 *
 * Requires a Firebase project (see js/firebase-config.js + README.md).
 * Until one is connected, every call fails closed with code NOT_CONFIGURED
 * and the UI says so — the rest of the site keeps working.
 *
 * SDK note: the Firebase AI Logic hybrid APIs used here
 * (`InferenceMode.PREFER_ON_DEVICE`, `response.inferenceSource`, and
 * `model.initializeDeviceModel()`) need Firebase JS SDK v13.0.0 or newer —
 * `initializeDeviceModel` does not exist in v12.x. The import map in
 * index.html pins v13.4.0.
 */
import { FIREBASE_CONFIG, APP_CHECK_DEBUG, isFirebaseConfigured } from './firebase-config.js';
import { buildBriefPrompt } from './hybrid-router.js';

export class HybridError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HybridError';
    this.code = code;
  }
}

let cachedModel = null;

/** Lazy-load the Firebase SDKs so a CDN failure only disables the brief. */
async function loadFirebaseModules() {
  try {
    const [appMod, appCheckMod, aiMod] = await Promise.all([
      import('firebase/app'),
      import('firebase/app-check'),
      import('firebase/ai'),
    ]);
    return { appMod, appCheckMod, aiMod };
  } catch (err) {
    throw new HybridError('SDK_LOAD_FAILED', `Could not load the Firebase SDKs from the CDN: ${err.message}`);
  }
}

async function getHybridModel() {
  if (cachedModel) return cachedModel;
  if (!isFirebaseConfigured()) {
    throw new HybridError(
      'NOT_CONFIGURED',
      'Firebase is not connected yet. Add the Firebase project config to js/firebase-config.js (see README.md) to enable the AI market brief.',
    );
  }
  const { appMod, appCheckMod, aiMod } = await loadFirebaseModules();
  const firebaseApp = appMod.initializeApp(FIREBASE_CONFIG);
  if (APP_CHECK_DEBUG) {
    // Debug provider: the SDK prints a debug token in the console that must
    // be registered in the Firebase console (App Check -> Manage debug tokens).
    // A provider object is mandatory for initializeAppCheck even in debug
    // mode — but in debug mode the SDK returns the debug token and never
    // calls this provider's getToken(). The CustomProvider below only exists
    // to satisfy that requirement; if debug mode is ever off it fails closed
    // with a clear error instead of silently passing a fake token.
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    appCheckMod.initializeAppCheck(firebaseApp, {
      provider: new appCheckMod.CustomProvider({
        getToken: () => Promise.reject(new Error(
          'No production App Check attestation provider is configured. This demo build uses the App Check debug provider (APP_CHECK_DEBUG=true); register the debug token printed in the browser console in the Firebase console.',
        )),
      }),
      isTokenAutoRefreshEnabled: true,
    });
  }
  const ai = aiMod.getAI(firebaseApp, { backend: new aiMod.GoogleAIBackend() });
  const model = aiMod.getGenerativeModel(ai, {
    mode: aiMod.InferenceMode.PREFER_ON_DEVICE,
    inCloudParams: {
      model: 'gemini-3.5-flash-lite',
      generationConfig: { maxOutputTokens: 400 },
    },
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
        initialPrompts: [
          {
            role: 'system',
            content: [{ type: 'text', value: 'You are a concise crypto market analyst. Answer in plain English.' }],
          },
        ],
      },
    },
  });
  cachedModel = model;
  return cachedModel;
}

/**
 * Generate the AI market brief from live dashboard facts.
 *
 * @param {object} facts — from buildBriefFacts(refreshAll()) in hybrid-router.js
 * @param {{ onDownloadProgress?: (fraction: number) => void }} [opts]
 * @returns {Promise<{ text: string, inferenceSource: string|null, latencyMs: number }>}
 */
export async function generateBrief(facts, opts = {}) {
  const started = performance.now();
  const model = await getHybridModel();
  // Must run after a user gesture (the button click) and before generateContent.
  // If the device has no on-device model this step is skipped and the SDK
  // falls back to the cloud model instead of failing.
  try {
    await model.initializeDeviceModel((fraction) => {
      if (opts.onDownloadProgress && typeof fraction === 'number') opts.onDownloadProgress(fraction);
    });
  } catch (err) {
    // On-device init is best-effort: no Nano on this browser, or the model
    // could not be prepared. generateContent() below still runs and the SDK
    // falls back to the cloud model.
    console.warn('[hybrid-ai] initializeDeviceModel skipped:', err && err.message ? err.message : err);
  }
  const prompt = buildBriefPrompt(facts);
  let result;
  try {
    result = await model.generateContent(prompt);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (/app-check|App Check/i.test(msg)) {
      throw new HybridError('APP_CHECK', `The cloud fallback was refused by Firebase App Check: ${msg} Register the debug token printed in the browser console (Firebase console -> App Check -> Manage debug tokens) and try again.`);
    }
    throw new HybridError('GENERATION_FAILED', `The brief could not be generated: ${msg}`);
  }
  const text = result.response.text();
  if (!text) throw new HybridError('EMPTY_RESPONSE', 'The model returned an empty brief.');
  return {
    text,
    inferenceSource: result.response.inferenceSource || null,
    latencyMs: Math.round(performance.now() - started),
  };
}

/** One-line status for the panel, checked without loading the SDKs. */
export function getBriefSetupStatus() {
  if (!isFirebaseConfigured()) {
    return {
      configured: false,
      text: 'Firebase is not connected yet — the brief is disabled until the project config is added (see README.md).',
    };
  }
  return {
    configured: true,
    text: 'Ready — on-device Gemini Nano when Chrome has it, cloud Gemini fallback via Firebase AI Logic.',
  };
}
