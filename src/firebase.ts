import { initializeApp, type FirebaseApp } from 'firebase/app';
import { CustomProvider, ReCaptchaEnterpriseProvider, initializeAppCheck } from 'firebase/app-check';
import {
  browserLocalPersistence, indexedDBLocalPersistence, initializeAuth, signInAnonymously, type Auth, type User,
} from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import { fetchAndActivate, getRemoteConfig, getValue, type RemoteConfig } from 'firebase/remote-config';
import {
  GoogleAIBackend, InferenceMode, InferenceSource as FbInferenceSource, getAI, getGenerativeModel, type GenerativeModel,
} from 'firebase/ai';
import { NANO_ENTITY_SCHEMA } from './pipeline/nanoDetector';
import { DEFAULT_ENABLED, ENTITY_TYPES, type EntityType, type InferenceSource, type ModelPort } from './pipeline/types';

const env = import.meta.env;

export const isExtension = typeof chrome !== 'undefined' && !!chrome.runtime?.id;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

export interface RemoteSettings {
  enabledTypes: EntityType[];
  cloudModel: string;
  maxLocalChars: number;
  nanoChunkChars: number;
}

export interface Services {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  rc: RemoteConfig;
  user: Promise<User | null>;
}

let services: Services | null = null;

export function initFirebase(): Services {
  if (services) return services;
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
    throw new Error('Firebase is not configured. Copy .env.example to .env and fill in your web app config, then rebuild.');
  }
  const app = initializeApp(firebaseConfig);

  // --- App Check (required by Firebase AI Logic) -------------------------------
  // Extensions cannot load reCAPTCHA (remote code is banned in MV3), so they use a
  // registered debug token — explicitly allowed by the hackathon rules.
  const debugToken = env.VITE_APPCHECK_DEBUG_TOKEN;
  const siteKey = env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
  if (isExtension || !siteKey || location.hostname === 'localhost') {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken || true;
  }
  initializeAppCheck(app, {
    provider: siteKey && !isExtension
      ? new ReCaptchaEnterpriseProvider(siteKey)
      : new CustomProvider({ getToken: () => Promise.reject(new Error('debug token mode')) }),
    isTokenAutoRefreshEnabled: true,
  });

  // --- Auth: anonymous, no popup resolver (works inside MV3 pages) -------------
  const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
  const user = signInAnonymously(auth).then((c) => c.user).catch((e) => {
    console.warn('[Airlock] Anonymous auth failed; ledger sync disabled.', e);
    return null;
  });

  const db = getFirestore(app);

  // --- Remote Config: redaction policy is tunable without shipping a new build --
  const rc = getRemoteConfig(app);
  rc.settings.minimumFetchIntervalMillis = env.DEV ? 0 : 60 * 60 * 1000;
  rc.defaultConfig = {
    enabled_entity_types: JSON.stringify(DEFAULT_ENABLED),
    cloud_model: '',
    max_local_chars: 6000,
    nano_chunk_chars: 3000,
  };

  services = { app, auth, db, rc, user };
  return services;
}

export async function loadRemoteSettings(rc: RemoteConfig): Promise<RemoteSettings> {
  try {
    await fetchAndActivate(rc);
  } catch (e) {
    console.warn('[Airlock] Remote Config fetch failed; using defaults.', e);
  }
  let enabled: EntityType[] = DEFAULT_ENABLED;
  try {
    const parsed = JSON.parse(getValue(rc, 'enabled_entity_types').asString()) as string[];
    enabled = parsed.filter((t): t is EntityType => (ENTITY_TYPES as readonly string[]).includes(t));
  } catch { /* keep defaults */ }
  return {
    enabledTypes: enabled,
    cloudModel: getValue(rc, 'cloud_model').asString(),
    maxLocalChars: getValue(rc, 'max_local_chars').asNumber() || 6000,
    nanoChunkChars: getValue(rc, 'nano_chunk_chars').asNumber() || 3000,
  };
}

// ---------------------------------------------------------------------------
// Firebase AI Logic — three models from one SDK, each pinned to a lane:
//   detector     ONLY_ON_DEVICE + JSON responseConstraint  → finds PII, raw text never leaves
//   localAnswer  ONLY_ON_DEVICE                            → answers raw text offline / for short docs
//   cloudAnswer  ONLY_IN_CLOUD                             → reasons over SCRUBBED text only
// We deliberately never hand raw text to a PREFER_* model: its silent cloud
// fallback would leak exactly the data Airlock exists to protect.
// ---------------------------------------------------------------------------
export interface Models {
  detector: GenerativeModel;
  localAnswer: GenerativeModel;
  cloudAnswer: GenerativeModel;
}

// Declaring languages avoids Chrome's output-language warning and enables its safety attestation.
const EN = {
  expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

export function createModels(app: FirebaseApp, settings: RemoteSettings): Models {
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const detector = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: { ...EN },
      promptOptions: { responseConstraint: NANO_ENTITY_SCHEMA },
    },
  });
  const localAnswer = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        ...EN,
        initialPrompts: [{ role: 'system', content: [{ type: 'text', value: 'You are a careful, concise assistant. Answer only from the document the user provides.' }] }],
      },
    },
  });
  const cloudAnswer = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    ...(settings.cloudModel ? { inCloudParams: { model: settings.cloudModel } } : {}),
  });
  return { detector, localAnswer, cloudAnswer };
}

/** Adapts a Firebase GenerativeModel to the pipeline's ModelPort. */
export function toPort(model: GenerativeModel): ModelPort {
  return {
    async generate(prompt: string) {
      const result = await model.generateContent(prompt);
      // SDK reports InferenceSource.ON_DEVICE ('on_device') or InferenceSource.IN_CLOUD ('in_cloud').
      const raw = result.response.inferenceSource;
      const source: InferenceSource =
        raw === FbInferenceSource.ON_DEVICE ? 'ON_DEVICE' : raw === FbInferenceSource.IN_CLOUD ? 'IN_CLOUD' : 'UNKNOWN';
      return { text: result.response.text(), source };
    },
  };
}

export type NanoState = 'checking' | 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported';

interface LanguageModelGlobal {
  availability(opts?: object): Promise<string>;
}

/** Reads Chrome's Prompt API status directly so the UI can explain what's going on. */
export async function nanoAvailability(): Promise<NanoState> {
  const LM = (globalThis as unknown as { LanguageModel?: LanguageModelGlobal }).LanguageModel;
  if (!LM) return 'unsupported';
  try {
    const a = await LM.availability();
    return (['available', 'downloadable', 'downloading', 'unavailable'].includes(a) ? a : 'unavailable') as NanoState;
  } catch {
    return 'unavailable';
  }
}

let deviceReady: Promise<void> | null = null;

/**
 * Must be called on/after a user gesture and before any ONLY_ON_DEVICE call
 * (otherwise those calls throw). Triggers the Gemini Nano download on first use.
 */
export function initDeviceModels(models: Models, onProgress: (fraction: number) => void): Promise<void> {
  deviceReady ??= Promise.all([
    models.detector.initializeDeviceModel(onProgress),
    models.localAnswer.initializeDeviceModel(onProgress),
  ]).then(() => undefined).catch((e) => { deviceReady = null; throw e; });
  return deviceReady;
}
