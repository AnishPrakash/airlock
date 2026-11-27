import { NANO_TYPES, type EntityType, type ModelPort, type Span } from './types';
import { escapeRegex } from './regexDetectors';

/** JSON schema handed to the on-device model as a responseConstraint. */
export const NANO_ENTITY_SCHEMA = {
  type: 'object',
  properties: {
    entities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          type: { type: 'string', enum: [...NANO_TYPES] },
        },
        required: ['text', 'type'],
      },
    },
  },
  required: ['entities'],
} as const;

export function buildNanoPrompt(chunk: string): string {
  return [
    'List every value in TEXT that identifies a person. Types: PERSON (people\'s names), ADDRESS (street/locality/PIN),',
    'ORG (employer, hospital, school), HEALTH (diagnosis, medicine), DOB (date of birth), OTHER_ID (policy, employee,',
    'vehicle, passport or other ID numbers). Copy values exactly; never invent. Skip [BRACKETED] placeholders: they are already hidden.',
    'Reply as JSON {"entities":[{"text","type"}]}.',
    'TEXT:',
    '"""',
    chunk,
    '"""',
  ].join('\n');
}

const GENERIC = new Set([
  'patient', 'doctor', 'dr', 'mr', 'mrs', 'ms', 'sir', 'madam', 'customer', 'account holder',
  'hospital', 'bank', 'the patient', 'name', 'consultant', 'nurse', 'father', 'mother', 'son',
  'daughter', 'husband', 'wife', 'user', 'you', 'me', 'i',
]);

interface NanoEntity {
  text: string;
  type: string;
}

/** Tolerant parse of the model's JSON (on-device output can be wrapped in code fences). */
export function parseNanoOutput(raw: string): NanoEntity[] {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first === -1 || last <= first) return [];
  try {
    const obj = JSON.parse(s.slice(first, last + 1)) as { entities?: unknown };
    if (!Array.isArray(obj.entities)) return [];
    return obj.entities.filter(
      (e): e is NanoEntity =>
        typeof e === 'object' && e !== null &&
        typeof (e as NanoEntity).text === 'string' && typeof (e as NanoEntity).type === 'string',
    );
  } catch {
    return [];
  }
}

/** Keep only entities that are plausible and literally present in the source (no hallucinations). */
export function groundEntities(source: string, entities: NanoEntity[], offset = 0): Span[] {
  const spans: Span[] = [];
  const allowed = new Set<string>(NANO_TYPES);
  for (const e of entities) {
    const value = e.text.trim().replace(/^["'“”]+|["'“”.,;:]+$/g, '');
    const type = e.type.toUpperCase();
    if (!allowed.has(type)) continue;
    if (value.length < 2 || value.length > 200) continue;
    if (GENERIC.has(value.toLowerCase())) continue;
    if (type === 'PERSON' && !/\p{Lu}/u.test(value)) continue;
    const re = new RegExp(escapeRegex(value), 'g');
    let found = false;
    for (const m of source.matchAll(re)) {
      found = true;
      spans.push({
        start: offset + m.index!,
        end: offset + m.index! + value.length,
        value,
        type: type as EntityType,
        detector: 'nano',
      });
    }
    if (!found) continue; // hallucinated or paraphrased — ignore
  }
  return spans;
}

/** Splits on paragraph boundaries, keeping chunks under `max` characters. */
export function chunkText(text: string, max: number): { text: string; offset: number }[] {
  const chunks: { text: string; offset: number }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + max);
    if (end < text.length) {
      const para = text.lastIndexOf('\n\n', end);
      const line = text.lastIndexOf('\n', end);
      const space = text.lastIndexOf(' ', end);
      const cut = [para, line, space].find((p) => p > start + max * 0.5);
      if (cut !== undefined && cut > start) end = cut;
    }
    chunks.push({ text: text.slice(start, end), offset: start });
    start = end;
  }
  return chunks;
}

/** Chrome's Prompt API throws QuotaExceededError ("The input is too large") past the device's input quota. */
export const isTooLarge = (e: unknown): boolean =>
  /too large|quota|exceed|context window/i.test(`${(e as Error)?.name ?? ''} ${(e as Error)?.message ?? e}`);

const MIN_CHUNK = 200;

/**
 * Chunk size this device's model accepts, learned from "too large" rejections. Shared across runs
 * (and persisted by the app) so the expensive "too large → split → retry" probing happens once.
 */
export const nanoLimit = { maxChars: Number.POSITIVE_INFINITY, calls: 0 };

/**
 * Runs the on-device model chunk by chunk. Never touches the network.
 * The real per-prompt quota varies by device/model build, so `chunkChars` is only a starting
 * point: any chunk the model rejects as too large is halved and retried, and later chunks are
 * pre-split to the smallest size that has worked so far.
 */
export async function detectWithNano(
  text: string,
  model: ModelPort,
  chunkChars: number,
  onProgress?: (done: number, total: number) => void,
): Promise<Span[]> {
  let maxOk = Math.min(chunkChars, nanoLimit.maxChars);
  const queue = chunkText(text, maxOk);
  const spans: Span[] = [];
  let done = 0;
  nanoLimit.calls = 0;
  while (queue.length) {
    const { text: chunk, offset } = queue.shift()!;
    if (chunk.length > maxOk) {
      queue.unshift(...chunkText(chunk, maxOk).map((c) => ({ text: c.text, offset: offset + c.offset })));
      continue;
    }
    let res;
    try {
      nanoLimit.calls++;
      res = await model.generate(buildNanoPrompt(chunk));
    } catch (e) {
      if (!isTooLarge(e) || chunk.length <= MIN_CHUNK) throw e;
      maxOk = Math.max(MIN_CHUNK, Math.floor(chunk.length / 2));
      nanoLimit.maxChars = Math.min(nanoLimit.maxChars, maxOk);
      queue.unshift(...chunkText(chunk, maxOk).map((c) => ({ text: c.text, offset: offset + c.offset })));
      continue;
    }
    if (res.source === 'IN_CLOUD') {
      // Defence in depth: the detector model is ONLY_ON_DEVICE, so this should be impossible.
      throw new Error('Entity detector ran in the cloud; refusing to continue.');
    }
    spans.push(...groundEntities(chunk, parseNanoOutput(res.text), offset));
    done++;
    onProgress?.(done, done + queue.length);
  }
  return spans;
}

/**
 * Nano tends to over-capture ("UPI to merchant@ybl", "LIC PREMIUM POLICY 583920114"), which hides
 * useful context from the cloud. Deterministic detectors are authoritative where they matched, so:
 *  - a Nano span that contains a deterministic value is dropped (the regex already covers it);
 *  - an OTHER_ID span is trimmed to its identifier token(s) (tokens containing a digit).
 */
export function refineNanoSpans(nano: Span[], deterministicValues: string[]): Span[] {
  const det = deterministicValues.map((v) => v.toLowerCase()).filter((v) => v.length >= 3);
  const out: Span[] = [];
  for (const s of nano) {
    const lower = s.value.toLowerCase();
    if (det.some((d) => d !== lower && lower.includes(d))) continue;
    if (s.type === 'OTHER_ID') {
      const tokens = [...s.value.matchAll(/[A-Za-z0-9][A-Za-z0-9\/._-]*\d[A-Za-z0-9\/._-]*/g)];
      if (!tokens.length) continue; // an "ID" with no digits is almost always a description
      const first = tokens[0];
      const last = tokens[tokens.length - 1];
      const start = first.index!;
      const end = last.index! + last[0].length;
      const value = s.value.slice(start, end);
      if (value.length < 4) continue;
      out.push({ ...s, start: s.start + start, end: s.start + end, value });
      continue;
    }
    out.push(s);
  }
  return out;
}

