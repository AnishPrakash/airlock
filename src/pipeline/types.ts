/** Every category Airlock can detect. */
export const ENTITY_TYPES = [
  'PERSON',
  'ADDRESS',
  'ORG',
  'HEALTH',
  'DOB',
  'EMAIL',
  'PHONE',
  'AADHAAR',
  'PAN',
  'CARD',
  'IFSC',
  'UPI',
  'ACCOUNT',
  'MEDICAL_ID',
  'OTHER_ID',
  'CUSTOM',
] as const;

export type EntityType = (typeof ENTITY_TYPES)[number];

/** Types the on-device model is asked to find (the rest are deterministic regex). */
export const NANO_TYPES = ['PERSON', 'ADDRESS', 'ORG', 'HEALTH', 'DOB', 'OTHER_ID'] as const satisfies readonly EntityType[];

/**
 * Default redaction set. Modelled on HIPAA Safe Harbor-style de-identification:
 * strip *who* the data is about (names, IDs, contact details, addresses, DOB),
 * keep *what* it says (diagnoses, amounts, merchants) so the cloud model can still reason.
 * Overridable via Remote Config `enabled_entity_types` and the in-app toggles.
 */
export const DEFAULT_ENABLED: EntityType[] = [
  'PERSON', 'ADDRESS', 'DOB', 'EMAIL', 'PHONE', 'AADHAAR', 'PAN', 'CARD',
  'IFSC', 'UPI', 'ACCOUNT', 'MEDICAL_ID', 'OTHER_ID', 'CUSTOM',
];

export type Detector = 'regex' | 'nano' | 'custom';

/** A sensitive span found in the source text. */
export interface Span {
  start: number;
  end: number; // exclusive
  value: string;
  type: EntityType;
  detector: Detector;
}

/** A unique sensitive value with its placeholder. */
export interface VaultEntry {
  placeholder: string; // e.g. [PERSON_1]
  value: string;
  type: EntityType;
  detector: Detector;
  occurrences: number;
}

export type InferenceSource = 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';

export interface GenerateResult {
  text: string;
  source: InferenceSource;
}

/** Minimal surface the pipeline needs from a model. Firebase models are adapted to this. */
export interface ModelPort {
  generate(prompt: string): Promise<GenerateResult>;
}

export type Policy = 'auto' | 'always-cloud' | 'local-only';

export type Route = 'LOCAL_RAW' | 'CLOUD_SCRUBBED';

export interface Step {
  name: string;
  where: 'device' | 'cloud';
  ms: number;
  detail?: string;
  source?: InferenceSource;
}

export interface AirlockConfig {
  policy: Policy;
  enabledTypes: EntityType[];
  customTerms: string[];
  /** Above this many characters (doc + question) the on-device model is not used for answering. */
  maxLocalChars: number;
  /** Chunk size for on-device entity extraction. */
  nanoChunkChars: number;
}

export interface AirlockRun {
  answer: string;
  route: Route;
  reason: string;
  entries: VaultEntry[];
  /** Exact text that was sent to the cloud, or null if nothing left the device. */
  cloudPayload: string | null;
  detectors: Detector[];
  nanoAvailable: boolean;
  steps: Step[];
  leakCheckPassed: boolean;
  charsSent: number;
  charsKeptLocal: number;
}
