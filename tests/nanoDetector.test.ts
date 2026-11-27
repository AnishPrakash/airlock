import { beforeEach, describe, expect, it } from 'vitest';
import { chunkText, detectWithNano, groundEntities, nanoLimit, parseNanoOutput, refineNanoSpans } from '../src/pipeline/nanoDetector';

beforeEach(() => { nanoLimit.maxChars = Number.POSITIVE_INFINITY; nanoLimit.calls = 0; });
import type { ModelPort, Span } from '../src/pipeline/types';

describe('parseNanoOutput', () => {
  it('parses fenced JSON and drops malformed items', () => {
    const raw = '```json\n{"entities":[{"text":"Priya","type":"PERSON"},{"oops":1}]}\n```';
    expect(parseNanoOutput(raw)).toEqual([{ text: 'Priya', type: 'PERSON' }]);
  });
  it('returns [] on garbage', () => {
    expect(parseNanoOutput('I cannot help with that')).toEqual([]);
  });
});

describe('groundEntities', () => {
  const src = 'Patient Priya Sharma, treated by Dr. Arun Mehta at 12 MG Road.';
  it('keeps only entities present verbatim', () => {
    const spans = groundEntities(src, [
      { text: 'Priya Sharma', type: 'PERSON' },
      { text: 'Rahul Verma', type: 'PERSON' }, // hallucinated
      { text: 'patient', type: 'PERSON' }, // generic
      { text: '12 MG Road', type: 'ADDRESS' },
      { text: 'Arun Mehta', type: 'WIZARD' }, // invalid type
    ]);
    expect(spans.map((s) => s.value)).toEqual(['Priya Sharma', '12 MG Road']);
    expect(src.slice(spans[0].start, spans[0].end)).toBe('Priya Sharma');
  });
});

describe('chunkText', () => {
  it('covers the whole text without overlap', () => {
    const text = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} with some words.`).join('\n\n');
    const chunks = chunkText(text, 200);
    expect(chunks.map((c) => c.text).join('')).toBe(text);
    expect(chunks.every((c) => c.text.length <= 200)).toBe(true);
    for (const c of chunks) expect(text.slice(c.offset, c.offset + c.text.length)).toBe(c.text);
  });
});

describe('detectWithNano', () => {
  it('maps chunk offsets back to the document', async () => {
    const doc = 'x'.repeat(150) + ' Meera Iyer lives here.';
    const model: ModelPort = {
      generate: async (p) => ({
        text: p.includes('Meera') ? '{"entities":[{"text":"Meera Iyer","type":"PERSON"}]}' : '{"entities":[]}',
        source: 'ON_DEVICE',
      }),
    };
    const spans = await detectWithNano(doc, model, 100);
    expect(spans).toHaveLength(1);
    expect(doc.slice(spans[0].start, spans[0].end)).toBe('Meera Iyer');
  });

  it('splits and retries chunks the device rejects as too large', async () => {
    const doc = 'Intro line. '.repeat(40) + 'Meera Iyer signed.\n' + 'Filler text here. '.repeat(40) + 'Ravi Kumar witnessed.';
    const prompts: number[] = [];
    const model: ModelPort = {
      generate: async (p) => {
        const chunk = p.slice(p.indexOf('"""') + 4, p.lastIndexOf('"""'));
        prompts.push(chunk.length);
        if (chunk.length > 300) throw Object.assign(new Error('The input is too large.'), { name: 'QuotaExceededError' });
        const ents = ['Meera Iyer', 'Ravi Kumar'].filter((n) => chunk.includes(n)).map((text) => ({ text, type: 'PERSON' }));
        return { text: JSON.stringify({ entities: ents }), source: 'ON_DEVICE' };
      },
    };
    const spans = await detectWithNano(doc, model, 4000);
    expect(spans.map((s) => s.value).sort()).toEqual(['Meera Iyer', 'Ravi Kumar']);
    for (const s of spans) expect(doc.slice(s.start, s.end)).toBe(s.value);
    expect(prompts.filter((n) => n <= 300).length).toBeGreaterThan(1);

    // Second run reuses the learned limit: no rejected attempts at all.
    prompts.length = 0;
    await detectWithNano(doc, model, 4000);
    expect(prompts.every((n) => n <= 300)).toBe(true);
  });

  it('rethrows errors that are not about size', async () => {
    const model: ModelPort = { generate: async () => { throw new Error('model crashed'); } };
    await expect(detectWithNano('x'.repeat(1000), model, 400)).rejects.toThrow('model crashed');
  });

  it('refuses if the detector reports cloud inference', async () => {
    const model: ModelPort = { generate: async () => ({ text: '{"entities":[]}', source: 'IN_CLOUD' }) };
    await expect(detectWithNano('hello', model, 100)).rejects.toThrow(/cloud/);
  });
});

describe('refineNanoSpans', () => {
  const sp = (value: string, type: Span['type'], start = 0): Span => ({ start, end: start + value.length, value, type, detector: 'nano' });
  it('drops Nano spans that swallow a regex match, keeping the description visible', () => {
    const out = refineNanoSpans([sp('UPI to unknown.merchant77@ybl', 'OTHER_ID')], ['unknown.merchant77@ybl']);
    expect(out).toEqual([]);
  });
  it('trims OTHER_ID to the identifier token', () => {
    const out = refineNanoSpans([sp('LIC PREMIUM POLICY 583920114', 'OTHER_ID', 10)], []);
    expect(out[0].value).toBe('583920114');
    expect(out[0].start).toBe(29);
  });
  it('keeps multi-token IDs and drops digit-free "IDs"', () => {
    expect(refineNanoSpans([sp('policy no. 11/2026/STR/558213', 'OTHER_ID')], [])[0].value).toBe('11/2026/STR/558213');
    expect(refineNanoSpans([sp('Star Health', 'OTHER_ID')], [])).toEqual([]);
  });
  it('leaves names alone', () => {
    expect(refineNanoSpans([sp('Arvind Krishnamurthy', 'PERSON')], ['50100234567891'])).toHaveLength(1);
  });
});
