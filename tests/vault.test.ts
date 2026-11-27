import { describe, expect, it } from 'vitest';
import { Vault, mergeSpans } from '../src/pipeline/vault';
import type { Span } from '../src/pipeline/types';

const span = (value: string, type: Span['type'], start = 0, detector: Span['detector'] = 'regex'): Span => ({
  start, end: start + value.length, value, type, detector,
});

describe('mergeSpans', () => {
  it('keeps the longer of overlapping spans', () => {
    const merged = mergeSpans([span('Priya', 'PERSON', 0, 'nano'), span('Priya Sharma', 'PERSON', 0, 'nano')]);
    expect(merged.map((s) => s.value)).toEqual(['Priya Sharma']);
  });
  it('prefers regex over nano on equal length', () => {
    const merged = mergeSpans([span('ABCPK1234F', 'OTHER_ID', 5, 'nano'), span('ABCPK1234F', 'PAN', 5, 'regex')]);
    expect(merged[0].type).toBe('PAN');
  });
});

describe('Vault', () => {
  it('scrubs every occurrence with stable placeholders and rehydrates', () => {
    const v = new Vault();
    v.add(span('Priya Sharma', 'PERSON'));
    v.add(span('98765 43210', 'PHONE'));
    const text = 'Priya Sharma (9876543210) called. priya sharma later confirmed on 98765-43210.';
    const scrubbed = v.scrub(text);
    expect(scrubbed).toBe('[PERSON_1] ([PHONE_1]) called. [PERSON_1] later confirmed on [PHONE_1].');
    expect(v.residualLeaks(scrubbed)).toEqual([]);
    expect(v.rehydrate('Contact [PERSON_1] at [ PHONE_1 ].')).toBe('Contact Priya Sharma at 98765 43210.');
  });

  it('dedupes the same value and numbers types independently', () => {
    const v = new Vault();
    expect(v.add(span('Ravi', 'PERSON')).placeholder).toBe('[PERSON_1]');
    expect(v.add(span('ravi', 'PERSON')).placeholder).toBe('[PERSON_1]');
    expect(v.add(span('Anita', 'PERSON')).placeholder).toBe('[PERSON_2]');
    expect(v.add(span('a@b.co', 'EMAIL')).placeholder).toBe('[EMAIL_1]');
  });

  it('does not re-match inside placeholders or partial words', () => {
    const v = new Vault();
    v.add(span('Ram', 'PERSON'));
    expect(v.scrub('Ram met Ramesh in Ramnagar. Ram left.')).toBe('[PERSON_1] met Ramesh in Ramnagar. [PERSON_1] left.');
  });

  it('leaves unknown placeholders untouched on rehydrate', () => {
    expect(new Vault().rehydrate('See [PERSON_9].')).toBe('See [PERSON_9].');
  });
});
