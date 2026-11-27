import type { EntityType, Span } from './types';
import { digitsOnly, luhnValid, verhoeffValid } from './validators';

interface RegexRule {
  type: EntityType;
  /** Must carry the `g` and `d` flags. */
  re: RegExp;
  /** Capture group holding the sensitive value (0 = whole match). */
  group?: number;
  validate?: (value: string) => boolean;
}

// Order does not matter: overlaps are resolved in mergeSpans (longest span wins).
export const RULES: RegexRule[] = [
  {
    type: 'EMAIL',
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/dg,
  },
  {
    // UPI VPA: handle@psp, where psp has no dot (that would be an email).
    type: 'UPI',
    re: /\b[A-Za-z0-9._-]{2,256}@(?:ok[a-z]+|ybl|ibl|axl|upi|paytm|apl|yapl|ptyes|ptaxis|pthdfc|ptsbi|[a-z]{2,15})\b(?![.@A-Za-z0-9])/dg,
  },
  {
    // Indian mobile: optional +91 / 0 prefix, 10 digits starting 6-9, allow one separator.
    type: 'PHONE',
    re: /(?<![\d+])(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/dg,
  },
  {
    // International phone with explicit + country code.
    type: 'PHONE',
    re: /(?<![\d])\+(?!91)\d{1,3}[\s-]?\(?\d{2,4}\)?(?:[\s-]?\d{2,4}){2,3}(?!\d)/dg,
  },
  {
    // Aadhaar: 12 digits, first digit 2-9, Verhoeff checksum.
    type: 'AADHAAR',
    re: /(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/dg,
    validate: (v) => digitsOnly(v).length === 12 && verhoeffValid(v),
  },
  {
    // PAN: AAAAA9999A, 4th char encodes holder type.
    type: 'PAN',
    re: /\b[A-Z]{3}[ABCFGHLJPTK][A-Z]\d{4}[A-Z]\b/dg,
  },
  {
    type: 'CARD',
    re: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/dg,
    validate: (v) => {
      const d = digitsOnly(v);
      return d.length >= 13 && d.length <= 19 && luhnValid(d);
    },
  },
  {
    type: 'IFSC',
    re: /\b[A-Z]{4}0[A-Z0-9]{6}\b/dg,
  },
  {
    // Bank account numbers only with context, otherwise every long number would match.
    type: 'ACCOUNT',
    re: /\b(?:a\/c|acct|account|ac)\.?\s*(?:no|number|num|#)?\.?\s*[:#-]?\s*((?:X{2,}|x{2,}|\*{2,})?\d[\d\s-]{6,20}\d)/dgi,
    group: 1,
  },
  {
    type: 'MEDICAL_ID',
    re: /\b(?:MRN|UHID|IP\s?No|OP\s?No|Patient\s?ID|Reg(?:istration)?\.?\s?No|ABHA(?:\s?(?:No|Number|ID))?)\.?\s*[:#-]?\s*([A-Z0-9][A-Z0-9/-]{3,24})/dgi,
    group: 1,
  },
  {
    // Insurance policy / claim numbers, only with context. Must contain a digit.
    type: 'OTHER_ID',
    re: /\b(?:policy|claim)(?:\s+(?:no|number|ref|id))?\.?\s*[:#-]?\s*((?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]{5,24})/dgi,
    group: 1,
  },
  {
    type: 'DOB',
    re: /\b(?:DOB|D\.O\.B\.?|Date\s+of\s+Birth|Born(?:\s+on)?)\s*[:-]?\s*(\d{1,2}[\/.\- ](?:\d{1,2}|[A-Za-z]{3,9})[\/.\- ]\d{2,4}|\d{4}-\d{2}-\d{2})/dgi,
    group: 1,
  },
];

/** Runs every deterministic rule over `text`. */
export function detectRegex(text: string): Span[] {
  const spans: Span[] = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    for (const m of text.matchAll(rule.re)) {
      const g = rule.group ?? 0;
      const idx = m.indices?.[g];
      const raw = m[g];
      if (!idx || raw === undefined) continue;
      // Trim trailing separators captured by the permissive digit groups.
      const value = raw.replace(/[\s-]+$/, '');
      if (rule.validate && !rule.validate(value)) continue;
      spans.push({ start: idx[0], end: idx[0] + value.length, value, type: rule.type, detector: 'regex' });
    }
  }
  return spans;
}

/** User-defined terms (project codenames, family names, etc.), matched case-insensitively. */
export function detectCustom(text: string, terms: string[]): Span[] {
  const spans: Span[] = [];
  for (const term of terms.map((t) => t.trim()).filter((t) => t.length >= 2)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(term)}(?![\\p{L}\\p{N}])`, 'giu');
    for (const m of text.matchAll(re)) {
      spans.push({ start: m.index!, end: m.index! + m[0].length, value: m[0], type: 'CUSTOM', detector: 'custom' });
    }
  }
  return spans;
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
