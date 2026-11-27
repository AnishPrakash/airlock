import type { EntityType, Span, VaultEntry } from './types';
import { escapeRegex } from './regexDetectors';

const DETECTOR_RANK = { regex: 3, custom: 2, nano: 1 } as const;

/** Resolves overlapping spans: longer wins; on ties, deterministic detectors beat the model. */
export function mergeSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort(
    (a, b) =>
      b.end - b.start - (a.end - a.start) ||
      DETECTOR_RANK[b.detector] - DETECTOR_RANK[a.detector] ||
      a.start - b.start,
  );
  const kept: Span[] = [];
  for (const s of sorted) {
    if (!kept.some((k) => s.start < k.end && k.start < s.end)) kept.push(s);
  }
  return kept.sort((a, b) => a.start - b.start);
}

/** Canonical form used to give the same value the same placeholder. */
export function normalizeValue(value: string): string {
  const v = value.trim();
  if (/^[\d\s+()-]+$/.test(v)) return v.replace(/\D/g, '');
  return v.toLowerCase().replace(/\s+/g, ' ');
}

/** Matches a value in text, tolerating whitespace/hyphen variations for numbers and case for words. */
export function valuePattern(value: string): RegExp {
  const v = value.trim();
  if (/^[\d\s+()-]+$/.test(v)) {
    const digits = v.replace(/\D/g, '').split('');
    return new RegExp(`(?<!\\d)${digits.map(escapeRegex).join('[\\s-]?')}(?!\\d)`, 'g');
  }
  const body = v.split(/\s+/).map(escapeRegex).join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
}

export class Vault {
  private byNorm = new Map<string, VaultEntry>();
  private byPlaceholder = new Map<string, VaultEntry>();
  private counters = new Map<EntityType, number>();

  add(span: Span): VaultEntry {
    const norm = normalizeValue(span.value);
    const existing = this.byNorm.get(norm);
    if (existing) return existing;
    const n = (this.counters.get(span.type) ?? 0) + 1;
    this.counters.set(span.type, n);
    const entry: VaultEntry = {
      placeholder: `[${span.type}_${n}]`,
      value: span.value,
      type: span.type,
      detector: span.detector,
      occurrences: 0,
    };
    this.byNorm.set(norm, entry);
    this.byPlaceholder.set(entry.placeholder, entry);
    return entry;
  }

  entries(): VaultEntry[] {
    return [...this.byNorm.values()];
  }

  /**
   * Replaces every occurrence of every vaulted value (not just the detected spans),
   * longest values first, using sentinels so placeholders are never re-matched.
   */
  scrub(text: string): string {
    const entries = this.entries().sort((a, b) => b.value.length - a.value.length);
    const sentinels: string[] = [];
    let out = text;
    for (const e of entries) {
      out = out.replace(valuePattern(e.value), () => {
        e.occurrences++;
        sentinels.push(e.placeholder);
        return `\u0000${sentinels.length - 1}\u0000`;
      });
    }
    return out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => sentinels[Number(i)]);
  }

  /** Puts real values back into a model answer. Runs on-device only. */
  rehydrate(text: string): string {
    return text.replace(/\[\s*([A-Z]+(?:_[A-Z]+)*_\d+)\s*\]/g, (whole, key: string) => {
      const entry = this.byPlaceholder.get(`[${key}]`);
      return entry ? entry.value : whole;
    });
  }

  /** Values that survived scrubbing (should be empty). Ignores very short values to avoid noise. */
  residualLeaks(scrubbed: string): string[] {
    return this.entries()
      .filter((e) => e.value.trim().length >= 3)
      .filter((e) => {
        const re = valuePattern(e.value);
        return re.test(scrubbed);
      })
      .map((e) => e.placeholder);
  }
}
