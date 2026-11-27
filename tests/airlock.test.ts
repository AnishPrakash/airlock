import { beforeEach, describe, expect, it } from 'vitest';
import { nanoLimit } from '../src/pipeline/nanoDetector';

beforeEach(() => { nanoLimit.maxChars = Number.POSITIVE_INFINITY; });
import { prescanDocument, questionNeedsNano, runAirlock, type AirlockDeps } from '../src/pipeline/airlock';
import { DEFAULT_ENABLED, type AirlockConfig, type ModelPort } from '../src/pipeline/types';

const DOC = [
  'Discharge summary',
  'Patient: Priya Sharma   UHID: MH-2024-88123   DOB: 14/03/1989',
  'Phone: +91 98765 43210   Email: priya.sharma@example.com',
  'Diagnosis: Type 2 diabetes mellitus. Started metformin 500 mg twice daily.',
  'Treating consultant: Dr. Arun Mehta.',
].join('\n');

const cfg = (over: Partial<AirlockConfig> = {}): AirlockConfig => ({
  policy: 'always-cloud', enabledTypes: DEFAULT_ENABLED, customTerms: [],
  maxLocalChars: 16000, nanoChunkChars: 2500, ...over,
});

const nanoDetector: ModelPort = {
  generate: async () => ({
    text: JSON.stringify({ entities: [
      { text: 'Priya Sharma', type: 'PERSON' },
      { text: 'Arun Mehta', type: 'PERSON' },
      { text: 'Type 2 diabetes mellitus', type: 'HEALTH' },
    ] }),
    source: 'ON_DEVICE',
  }),
};

function deps(over: Partial<AirlockDeps> = {}): AirlockDeps & { sent: string[] } {
  const sent: string[] = [];
  const cloudAnswer: ModelPort = {
    generate: async (prompt) => {
      sent.push(prompt);
      return { text: '[PERSON_1] has diabetes; contact [PHONE_1]. Consultant: [PERSON_2].', source: 'IN_CLOUD' };
    },
  };
  return {
    sent,
    detector: nanoDetector,
    localAnswer: { generate: async () => ({ text: 'local answer', source: 'ON_DEVICE' }) },
    cloudAnswer,
    isOnline: () => true,
    ...over,
  };
}

describe('runAirlock', () => {
  it('never sends identifiers to the cloud, and rehydrates the answer', async () => {
    const d = deps();
    const run = await runAirlock(DOC, 'Summarise my condition', cfg(), d);
    expect(run.route).toBe('CLOUD_SCRUBBED');
    const payload = d.sent[0];
    for (const secret of ['Priya', 'Sharma', 'Arun Mehta', 'MH-2024-88123', '14/03/1989', '98765', 'priya.sharma@example.com']) {
      expect(payload).not.toContain(secret);
    }
    // Health content is kept by default (de-identification, not de-information).
    expect(payload).toContain('Type 2 diabetes mellitus');
    expect(run.answer).toBe('Priya Sharma has diabetes; contact +91 98765 43210. Consultant: Arun Mehta.');
    expect(run.detectors).toContain('nano');
    expect(run.leakCheckPassed).toBe(true);
  });

  it('can redact health data when HEALTH is enabled', async () => {
    const d = deps();
    await runAirlock(DOC, 'Summarise', cfg({ enabledTypes: [...DEFAULT_ENABLED, 'HEALTH'] }), d);
    expect(d.sent[0]).not.toContain('diabetes mellitus');
  });

  it('also scrubs PII typed into the question', async () => {
    const d = deps();
    await runAirlock(DOC, 'Email the summary to arjun.k@example.org', cfg(), d);
    expect(d.sent[0]).not.toContain('arjun.k@example.org');
    expect(d.sent[0]).toMatch(/\[EMAIL_2\]/);
  });

  it('auto policy answers on-device when it fits — zero bytes sent', async () => {
    const d = deps();
    const run = await runAirlock(DOC, 'Summarise', cfg({ policy: 'auto' }), d);
    expect(run.route).toBe('LOCAL_RAW');
    expect(run.charsSent).toBe(0);
    expect(d.sent).toHaveLength(0);
  });

  it('auto policy falls back to SCRUBBED cloud (never raw) when the local model fails', async () => {
    const d = deps({ localAnswer: { generate: async () => { throw new Error('model crashed'); } } });
    const run = await runAirlock(DOC, 'Summarise', cfg({ policy: 'auto' }), d);
    expect(run.route).toBe('CLOUD_SCRUBBED');
    expect(d.sent[0]).not.toContain('Priya');
  });

  it('auto policy uses scrubbed cloud for documents too long for Nano', async () => {
    const d = deps();
    const run = await runAirlock(DOC, 'Summarise', cfg({ policy: 'auto', maxLocalChars: 50 }), d);
    expect(run.route).toBe('CLOUD_SCRUBBED');
  });

  it('works without Nano using regex only', async () => {
    const d = deps({ detector: null, localAnswer: null });
    const run = await runAirlock(DOC, 'Summarise', cfg(), d);
    expect(run.nanoAvailable).toBe(false);
    expect(d.sent[0]).not.toContain('MH-2024-88123');
    expect(d.sent[0]).not.toContain('98765');
  });

  it('answers on-device when offline', async () => {
    const d = deps({ isOnline: () => false });
    const run = await runAirlock(DOC, 'Summarise', cfg(), d);
    expect(run.route).toBe('LOCAL_RAW');
    expect(d.sent).toHaveLength(0);
  });

  it('falls back on-device if the cloud call fails', async () => {
    const d = deps({ cloudAnswer: { generate: async () => { throw new Error('network'); } } });
    const run = await runAirlock(DOC, 'Summarise', cfg(), d);
    expect(run.route).toBe('LOCAL_RAW');
  });

  it('local-only refuses when Nano is missing', async () => {
    await expect(runAirlock(DOC, 'q', cfg({ policy: 'local-only' }), deps({ localAnswer: null }))).rejects.toThrow(/on-device/);
  });

  it('runs Gemini Nano once for question + document (latency)', async () => {
    let calls = 0;
    const counting: ModelPort = { generate: async (p) => { calls++; return nanoDetector.generate(p); } };
    const d = deps({ detector: counting });
    await runAirlock(DOC, 'Please summarise this discharge summary for Arun Mehta', cfg(), d);
    expect(calls).toBe(1);
    expect(d.sent[0]).not.toContain('Arun Mehta');
  });

  it('masks regex-found values before Nano sees the text (less output, faster)', async () => {
    const seen: string[] = [];
    const spy: ModelPort = { generate: async (p) => { seen.push(p); return nanoDetector.generate(p); } };
    await runAirlock(DOC, 'Summarise', cfg(), deps({ detector: spy }));
    expect(seen).toHaveLength(1);
    for (const v of ['MH-2024-88123', '98765 43210', 'priya.sharma@example.com', '14/03/1989']) expect(seen[0]).not.toContain(v);
    expect(seen[0]).toContain('Priya Sharma'); // names are Nano's job
  });

  it('ignores placeholders Nano echoes back', async () => {
    const echo: ModelPort = { generate: async () => ({ text: '{"entities":[{"text":"[PHONE_1]","type":"OTHER_ID"},{"text":"Priya Sharma","type":"PERSON"}]}', source: 'ON_DEVICE' }) };
    const d = deps({ detector: echo });
    const run = await runAirlock(DOC, 'Summarise', cfg(), d);
    expect(run.entries.some((e) => e.value.includes('['))).toBe(false);
    expect(d.sent[0]).not.toContain('Priya Sharma');
  });

  it('uses a pre-scan of the document: no Nano call at ask time', async () => {
    const prescan = await prescanDocument(DOC, { customTerms: [], nanoChunkChars: 2500 }, nanoDetector);
    let calls = 0;
    const counting: ModelPort = { generate: async (p) => { calls++; return nanoDetector.generate(p); } };
    const d = deps({ detector: counting, prescan });
    const run = await runAirlock(DOC, 'Summarise my condition', cfg(), d);
    expect(calls).toBe(0);
    expect(d.sent[0]).not.toContain('Priya Sharma');
    expect(d.sent[0]).not.toContain('Arun Mehta');
    expect(run.steps.some((st) => st.name.includes('pre-scanned'))).toBe(true);
  });

  it('runs Nano on the question alone when it may name someone new', async () => {
    const prescan = await prescanDocument(DOC, { customTerms: [], nanoChunkChars: 2500 }, nanoDetector);
    const seen: string[] = [];
    const qDetector: ModelPort = { generate: async (p) => {
      seen.push(p);
      return { text: '{"entities":[{"text":"Rahul Verma","type":"PERSON"}]}', source: 'ON_DEVICE' };
    } };
    const d = deps({ detector: qDetector, prescan });
    await runAirlock(DOC, 'Draft a note to Rahul Verma about this', cfg(), d);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain('Priya Sharma'); // only the question was scanned
    expect(d.sent[0]).not.toContain('Rahul Verma');
  });

  it('ignores a stale pre-scan of a different document', async () => {
    const prescan = await prescanDocument('Some other text by Zed Q.', { customTerms: [], nanoChunkChars: 2500 }, nanoDetector);
    const d = deps({ prescan });
    await runAirlock(DOC, 'Summarise', cfg(), d);
    expect(d.sent[0]).not.toContain('Priya Sharma');
  });

  it('questionNeedsNano heuristic', () => {
    expect(questionNeedsNano('Summarise my spending by category and flag anything unusual.')).toBe(false);
    expect(questionNeedsNano('Explain my diagnosis and medicines in simple words')).toBe(false);
    expect(questionNeedsNano('What did the ATM and UPI entries cost?')).toBe(false);
    expect(questionNeedsNano('Email the summary to Rahul')).toBe(true);
  });

  it('custom terms are always redacted', async () => {
    const d = deps();
    await runAirlock(DOC + '\nProject Orion budget attached.', 'Summarise', cfg({ customTerms: ['Orion'] }), d);
    expect(d.sent[0]).not.toContain('Orion');
    expect(d.sent[0]).toContain('[CUSTOM_1]');
  });
});
