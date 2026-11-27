import { detectCustom, detectRegex } from './regexDetectors';
import { detectWithNano, nanoLimit, refineNanoSpans } from './nanoDetector';
import { Vault, mergeSpans } from './vault';
import type {
  AirlockConfig, AirlockRun, Detector, ModelPort, Span, Step,
} from './types';

export interface AirlockDeps {
  /** On-device entity extractor (ONLY_ON_DEVICE + JSON constraint). null when Nano is unavailable. */
  detector: ModelPort | null;
  /** On-device answer model (ONLY_ON_DEVICE). null when Nano is unavailable. */
  localAnswer: ModelPort | null;
  /** Cloud answer model (ONLY_IN_CLOUD). Only ever receives scrubbed text. */
  cloudAnswer: ModelPort;
  isOnline: () => boolean;
  now?: () => number;
  onStatus?: (msg: string) => void;
  /** Result of scanning this document on-device before the user asked (see prescanDocument). */
  prescan?: Prescan | null;
}

/** On-device entity scan of a document, done ahead of time so Nano's latency is hidden. */
export interface Prescan {
  doc: string;
  spans: Span[];
  ms: number;
  calls: number;
}

const PLACEHOLDER = /\[[A-Z]+(?:_[A-Z]+)*_\d+\]/;

/** Masks everything the deterministic detectors find, so Nano only has to look for the rest. */
function premasked(text: string, customTerms: string[]): string {
  const v = new Vault();
  for (const sp of mergeSpans([...detectRegex(text), ...detectCustom(text, customTerms)])) v.add(sp);
  return v.scrub(text);
}

/**
 * Runs Gemini Nano over a document as soon as it is loaded, before the user has asked anything.
 * Nano on integrated GPUs can take tens of seconds; doing it while the user types hides that.
 */
export async function prescanDocument(
  doc: string,
  cfg: Pick<AirlockConfig, 'customTerms' | 'nanoChunkChars'>,
  detector: ModelPort,
  onProgress?: (done: number, total: number) => void,
  now: () => number = () => performance.now(),
): Promise<Prescan> {
  const t0 = now();
  const spans = await detectWithNano(premasked(doc, cfg.customTerms), detector, cfg.nanoChunkChars, onProgress);
  return { doc, spans: spans.filter((x) => !PLACEHOLDER.test(x.value)), ms: Math.round(now() - t0), calls: nanoLimit.calls };
}

const NOT_NAMES = new Set(['i', 'what', 'which', 'who', 'how', 'why', 'when', 'where', 'please', 'summarise', 'summarize', 'explain', 'list', 'is', 'are', 'can', 'my', 'the']);

/**
 * Does the question need its own Nano pass? Only if it may name someone regex can't judge:
 * a capitalised word after the first one (acronyms like UPI/ATM excluded). Values that also
 * appear in the document are covered by the value-based vault either way.
 */
export function questionNeedsNano(question: string): boolean {
  const words = question.trim().split(/\s+/).slice(1).map((w) => w.replace(/[^\p{L}'.-]/gu, ''));
  return words.some((w) => /^\p{Lu}\p{Ll}/u.test(w) && !NOT_NAMES.has(w.toLowerCase()));
}

export class AirlockError extends Error {}

export function buildCloudPrompt(doc: string, question: string): string {
  return [
    'You are answering a question about a document. Sensitive values in it were replaced on the user\'s device with placeholders of the form [TYPE_n], for example [PERSON_n] or [ACCOUNT_n].',
    'Rules: refer to those values ONLY by their exact placeholder, keeping the square brackets. Never guess, reconstruct or comment on the hidden values. Answer the question directly and concisely, using markdown lists where helpful.',
    '',
    'DOCUMENT:',
    '"""',
    doc,
    '"""',
    '',
    `QUESTION: ${question}`,
  ].join('\n');
}

export function buildLocalPrompt(doc: string, question: string): string {
  return [
    'Answer the question using only the document below. Be concise and accurate. If the answer is not in the document, say so.',
    '',
    'DOCUMENT:',
    '"""',
    doc,
    '"""',
    '',
    `QUESTION: ${question}`,
  ].join('\n');
}

export async function runAirlock(
  doc: string,
  question: string,
  cfg: AirlockConfig,
  deps: AirlockDeps,
): Promise<AirlockRun> {
  const now = deps.now ?? (() => performance.now());
  const status = deps.onStatus ?? (() => {});
  const steps: Step[] = [];
  const total = doc.length + question.length;
  const fitsLocal = total <= cfg.maxLocalChars;
  const canLocal = deps.localAnswer !== null && fitsLocal;

  const timed = async <T>(name: string, where: Step['where'], fn: () => Promise<T>, detail?: string) => {
    const t0 = now();
    const out = await fn();
    steps.push({ name, where, ms: Math.round(now() - t0), detail });
    return out;
  };

  const answerLocally = async (reason: string): Promise<AirlockRun> => {
    status('Answering on-device…');
    const res = await timed('Answer on-device (raw text, never leaves device)', 'device', () =>
      deps.localAnswer!.generate(buildLocalPrompt(doc, question)),
    );
    steps[steps.length - 1].source = res.source;
    if (res.source === 'IN_CLOUD') throw new AirlockError('Local model reported cloud inference; aborting.');
    return {
      answer: res.text, route: 'LOCAL_RAW', reason, entries: [], cloudPayload: null,
      detectors: [], nanoAvailable: deps.detector !== null, steps, leakCheckPassed: true,
      charsSent: 0, charsKeptLocal: total,
    };
  };

  // ---- 1. Policy: purely local ------------------------------------------------
  if (cfg.policy === 'local-only') {
    if (!deps.localAnswer) throw new AirlockError('Local-only mode needs the on-device model, which is unavailable in this browser.');
    if (!fitsLocal) throw new AirlockError(`Document is too long for the on-device model (${total} > ${cfg.maxLocalChars} chars). Shorten it or allow scrubbed cloud.`);
    return answerLocally('Local-only policy');
  }

  // ---- 2. Auto: try on-device first; the fallback path is scrubbed, never raw ---
  let fallbackReason = '';
  if (cfg.policy === 'auto') {
    if (canLocal) {
      try {
        return await answerLocally('Fits on-device: answered locally, nothing sent');
      } catch (e) {
        fallbackReason = `On-device answer failed (${(e as Error).message}); falling back to scrubbed cloud`;
      }
    } else if (!fitsLocal) {
      fallbackReason = `Too long for on-device model (${total} chars); using scrubbed cloud`;
    } else {
      fallbackReason = 'On-device model unavailable; using scrubbed cloud';
    }
  } else {
    fallbackReason = 'Policy: always use cloud, scrubbed';
  }

  if (!deps.isOnline()) {
    if (canLocal) return answerLocally('Offline: answered on-device');
    throw new AirlockError('Offline and the on-device model cannot handle this request.');
  }

  // ---- 3. Detect on-device --------------------------------------------------
  const detectors = new Set<Detector>(['regex']);
  if (cfg.customTerms.length) detectors.add('custom');
  const enabled = new Set(cfg.enabledTypes);
  const keep = (s: Span) => s.type === 'CUSTOM' || enabled.has(s.type);

  status('Scanning with deterministic detectors…');
  const docSpans = await timed('Regex + checksum detectors', 'device', async () => [
    ...detectRegex(doc), ...detectCustom(doc, cfg.customTerms),
  ]);
  const qSpans = [...detectRegex(question), ...detectCustom(question, cfg.customTerms)];

  // Nano is the slow step (seconds per call on integrated GPUs). To keep it off the critical path:
  //  - if the document was pre-scanned while the user typed, reuse that result;
  //  - everything the deterministic detectors found is masked before Nano reads the text;
  //  - otherwise question + document go through it together, in as few calls as fit.
  // Nano's values feed the value-based vault, so offsets into the masked text don't matter.
  const nanoSpans: Span[] = [];
  let nanoAvailable = deps.detector !== null;
  const callsLabel = (n: number) => `${n} call${n === 1 ? '' : 's'}${Number.isFinite(nanoLimit.maxChars) ? `, chunk ≤ ${nanoLimit.maxChars} chars` : ''}`;
  if (deps.detector) {
    try {
      if (deps.prescan && deps.prescan.doc === doc) {
        nanoSpans.push(...deps.prescan.spans);
        steps.push({
          name: 'Gemini Nano entity extraction (pre-scanned while you typed)', where: 'device', ms: deps.prescan.ms,
          source: 'ON_DEVICE', detail: `${deps.prescan.calls} call${deps.prescan.calls === 1 ? '' : 's'}, 0 ms added to this request`,
        });
        if (questionNeedsNano(question)) {
          const q = await timed('Gemini Nano on question', 'device', () =>
            detectWithNano(premasked(question, cfg.customTerms), deps.detector!, cfg.nanoChunkChars));
          steps[steps.length - 1].source = 'ON_DEVICE';
          nanoSpans.push(...q.filter((x) => !PLACEHOLDER.test(x.value)));
        }
      } else {
        const nano = await timed('Gemini Nano entity extraction', 'device', () =>
          detectWithNano(premasked(`${question}\n\n${doc}`, cfg.customTerms), deps.detector!, cfg.nanoChunkChars,
            (d, t) => status(`On-device model scanning… ${d}/${t}`)),
        );
        steps[steps.length - 1].source = 'ON_DEVICE';
        steps[steps.length - 1].detail = callsLabel(nanoLimit.calls);
        nanoSpans.push(...nano.filter((x) => !PLACEHOLDER.test(x.value)));
      }
      detectors.add('nano');
    } catch (e) {
      nanoAvailable = false;
      steps.push({ name: 'Gemini Nano entity extraction', where: 'device', ms: 0, detail: `skipped: ${(e as Error).message}` });
    }
  }

  // ---- 4. Scrub + verify -------------------------------------------------------
  const vault = new Vault();
  // Deterministic detectors are added first so they win the placeholder type for shared values.
  for (const s of [
    ...mergeSpans(docSpans.filter(keep)),
    ...mergeSpans(qSpans.filter(keep)),
    ...mergeSpans(refineNanoSpans(nanoSpans, [...docSpans, ...qSpans].map((x) => x.value)).filter(keep)),
  ]) vault.add(s);
  const scrubbedDoc = vault.scrub(doc);
  const scrubbedQ = vault.scrub(question);
  const payload = buildCloudPrompt(scrubbedDoc, scrubbedQ);
  const leaks = vault.residualLeaks(payload);
  steps.push({ name: 'Scrub + leak check', where: 'device', ms: 0, detail: `${vault.entries().length} unique values vaulted, ${leaks.length} residual` });
  if (leaks.length) {
    if (canLocal) return answerLocally(`Leak check failed for ${leaks.join(', ')}: refused to send, answered on-device`);
    throw new AirlockError(`Leak check failed (${leaks.join(', ')}); nothing was sent.`);
  }

  // ---- 5. Cloud reasoning on scrubbed text -----------------------------------
  status('Sending scrubbed text to Gemini in the cloud…');
  let cloudText: string;
  try {
    const res = await timed('Gemini (cloud) on scrubbed text', 'cloud', () => deps.cloudAnswer.generate(payload));
    steps[steps.length - 1].source = res.source;
    cloudText = res.text;
  } catch (e) {
    if (canLocal) return answerLocally(`Cloud failed (${(e as Error).message}): answered on-device`);
    throw e;
  }

  // ---- 6. Rehydrate on-device ------------------------------------------------
  const answer = await timed('Rehydrate placeholders', 'device', async () => vault.rehydrate(cloudText));
  const entries = vault.entries();
  const hidden = entries.reduce((n, e) => n + e.value.length * Math.max(1, e.occurrences), 0);

  return {
    answer, route: 'CLOUD_SCRUBBED', reason: fallbackReason, entries, cloudPayload: payload,
    detectors: [...detectors], nanoAvailable, steps, leakCheckPassed: true,
    charsSent: payload.length, charsKeptLocal: hidden,
  };
}
