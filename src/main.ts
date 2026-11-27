import './styles.css';
import {
  createModels, initDeviceModels, initFirebase, isExtension, loadRemoteSettings, nanoAvailability, toPort,
  type Models, type NanoState, type RemoteSettings, type Services,
} from './firebase';
import { loadSettings, recentRuns, saveRun, saveSettings, type LedgerRecord } from './ledger';
import { AirlockError, prescanDocument, runAirlock, type Prescan } from './pipeline/airlock';
import { nanoLimit } from './pipeline/nanoDetector';
import { DEFAULT_ENABLED, ENTITY_TYPES, type AirlockRun, type EntityType, type Policy } from './pipeline/types';
import { SAMPLES } from './samples';

// ---------------------------------------------------------------- state
const state = {
  doc: '',
  question: '',
  policy: 'auto' as Policy,
  enabledTypes: [...DEFAULT_ENABLED] as EntityType[],
  customTerms: [] as string[],
  nano: 'checking' as NanoState,
  downloadProgress: null as number | null,
  online: navigator.onLine,
  busy: false,
  status: '',
  error: '',
  setupError: '',
  run: null as AirlockRun | null,
  tab: 'local' as 'local' | 'cloud' | 'steps',
  history: [] as LedgerRecord[],
  uid: null as string | null,
  remote: null as RemoteSettings | null,
};

let svc: Services | null = null;
let models: Models | null = null;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Tiny, safe markdown: escape first, then headings / hr / bold / italic / bullets / paragraphs. */
function md(text: string): string {
  const inline = (l: string) =>
    l.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)([^*]+?)\*(?!\*)/g, '$1<i>$2</i>');
  let html = '';
  let inList = false;
  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };
  for (const raw of esc(text).split('\n')) {
    const line = raw.trim();
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    const item = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) { closeList(); html += '<hr/>'; }
    else if (heading) { closeList(); html += `<h4>${inline(heading[1])}</h4>`; }
    else if (item) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(item[1])}</li>`;
    } else {
      closeList();
      if (line) html += `<p>${inline(line)}</p>`;
    }
  }
  closeList();
  return html;
}

const highlightPlaceholders = (s: string) =>
  esc(s).replace(/\[[A-Z]+(?:_[A-Z]+)*_\d+\]/g, (m) => `<span class="ph">${m}</span>`);

// ---------------------------------------------------------------- render
function nanoPill(): string {
  const map: Record<NanoState, [string, string]> = {
    checking: ['', 'Checking on-device AI…'],
    available: ['ok', 'Gemini Nano ready'],
    downloadable: ['warn', 'Gemini Nano not downloaded'],
    downloading: ['warn', 'Gemini Nano downloading'],
    unavailable: ['bad', 'Gemini Nano unavailable'],
    unsupported: ['bad', 'No on-device AI in this browser'],
  };
  const [cls, label] = map[state.nano];
  return `<span class="pill ${cls}"><i></i>${label}</span>`;
}

function render(): void {
  const r = state.run;
  $('#app').innerHTML = `
  <div class="wrap">
    <header>
      <div class="brand"><div class="logo"></div><div><h1>Airlock</h1><small>Identifiers stay on your device. The cloud only sees placeholders.</small></div></div>
      <div class="pills">
        ${nanoPill()}
        <span class="pill ${state.online ? 'cloud' : 'warn'}"><i></i>${state.online ? 'Online' : 'Offline: on-device only'}</span>
        <span class="pill"><i></i>${isExtension ? 'Chrome extension' : 'Web app'}</span>
      </div>
    </header>

    ${state.setupError ? `<div class="banner bad">${esc(state.setupError)}</div>` : ''}
    ${state.nano === 'downloadable' || state.nano === 'downloading' ? `
      <div class="banner">On-device AI is supported but Gemini Nano isn't downloaded yet. It's a one-time download of a few GB.
        <div class="row" style="margin-top:8px"><button class="btn small" id="dl">Download Gemini Nano</button>
        ${state.downloadProgress !== null ? `<span class="muted">${Math.round(state.downloadProgress * 100)}%</span>` : ''}</div>
        ${state.downloadProgress !== null ? `<div class="progress"><div style="width:${state.downloadProgress * 100}%"></div></div>` : ''}
      </div>` : ''}
    ${state.nano === 'unsupported' || state.nano === 'unavailable' ? `
      <div class="banner">No on-device model: Airlock still works, using checksum-validated regex detection and sending only scrubbed text to the cloud. For full protection use Chrome 139+ on desktop with <code>chrome://flags/#prompt-api-multimodal-input</code> enabled.</div>` : ''}

    <div class="cols">
      <div class="card">
        <h2>1 · Document</h2>
        <div class="row" style="margin-bottom:8px">
          ${isExtension ? '<button class="btn small" id="grab">Use current tab</button>' : ''}
          <select class="btn small" id="sample"><option value="">Load a sample…</option>${SAMPLES.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('')}</select>
          <button class="btn small" id="clear">Clear</button>
          <span class="muted" id="count">${state.doc.length.toLocaleString()} chars</span>
          <span class="muted" id="scan" style="color:var(--local)">${esc(prescanLabel)}</span>
        </div>
        <textarea id="doc" placeholder="Paste a medical report, bank statement, contract, HR letter…">${esc(state.doc)}</textarea>

        <h2 style="margin-top:14px">2 · Question</h2>
        <input type="text" id="q" placeholder="e.g. Summarise my spending by category" value="${esc(state.question)}" />
        <div class="row spread" style="margin-top:10px">
          <div class="seg" id="policy">
            <button data-p="auto" class="${state.policy === 'auto' ? 'on' : ''}" title="On-device if it fits; otherwise scrub and use cloud">Auto</button>
            <button data-p="always-cloud" class="${state.policy === 'always-cloud' ? 'on' : ''}" title="Always scrub, then use the more capable cloud model">Scrubbed cloud</button>
            <button data-p="local-only" class="${state.policy === 'local-only' ? 'on' : ''}" title="Nothing ever leaves this device">Local only</button>
          </div>
          <button class="btn primary" id="ask" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Working…' : 'Ask privately'}</button>
        </div>
        <div class="status ${state.error ? 'error' : ''}" style="margin-top:8px">${esc(state.error || state.status)}</div>

        <details style="margin-top:8px">
          <summary>Redaction settings</summary>
          <div class="types">${ENTITY_TYPES.filter((t) => t !== 'CUSTOM').map((t) => `
            <label><input type="checkbox" data-type="${t}" ${state.enabledTypes.includes(t) ? 'checked' : ''}/> ${t}</label>`).join('')}</div>
          <div class="muted">Default follows de-identification practice: remove <i>who</i> (names, IDs, contacts, addresses, DOB) and keep <i>what</i> (diagnoses, amounts, merchants) so the cloud can still reason. Defaults come from Remote Config.</div>
          <label class="muted" style="display:block;margin-top:10px">Always redact these terms (one per line: family names, project codenames, employer…)</label>
          <textarea id="terms" rows="3">${esc(state.customTerms.join('\n'))}</textarea>
          <div class="row" style="margin-top:6px"><button class="btn small" id="saveSettings">Save to my account</button><span class="muted">${state.uid ? 'Synced via Firestore' : 'Not signed in'}</span></div>
        </details>
      </div>

      <div>
        <div class="card">
          <h2>3 · Answer</h2>
          ${r ? `
            <span class="route ${r.route === 'LOCAL_RAW' ? 'local' : 'cloud'}">${r.route === 'LOCAL_RAW'
              ? '● Answered on-device · 0 bytes left this device'
              : `● Answered by Gemini in the cloud · ${r.entries.length} identifiers never left this device`}</span>
            <div class="muted" style="margin-top:6px">${esc(r.reason)}</div>
            <div class="answer">${md(r.answer)}</div>` : '<div class="empty">Ask a question to see the answer and exactly what (if anything) left your device.</div>'}
        </div>

        <div class="card" style="margin-top:14px">
          <h2>Privacy ledger</h2>
          ${r ? `
            <div class="stats">
              <div class="stat local"><b>${r.entries.length}</b><span>unique identifiers kept on device</span></div>
              <div class="stat cloud"><b>${r.charsSent.toLocaleString()}</b><span>chars sent (all scrubbed)</span></div>
              <div class="stat"><b>${r.detectors.length ? r.detectors.join(' + ') : 'none'}</b><span>detectors used</span></div>
            </div>
            <div class="tabs">
              <button data-tab="local" class="${state.tab === 'local' ? 'on' : ''}">Kept on device</button>
              <button data-tab="cloud" class="${state.tab === 'cloud' ? 'on' : ''}">What the cloud saw</button>
              <button data-tab="steps" class="${state.tab === 'steps' ? 'on' : ''}">Timeline</button>
            </div>
            ${state.tab === 'local' ? (r.entries.length ? `
              <table><thead><tr><th>Placeholder</th><th>Type</th><th>Real value (hover)</th><th>Found by</th><th>×</th></tr></thead><tbody>
              ${r.entries.map((e) => `<tr><td><span class="ph">${esc(e.placeholder)}</span></td><td>${e.type}</td><td><span class="masked">${esc(e.value)}</span></td><td>${e.detector === 'nano' ? 'Gemini Nano' : e.detector}</td><td>${e.occurrences}</td></tr>`).join('')}
              </tbody></table>` : `<div class="empty">${r.route === 'LOCAL_RAW' ? 'Nothing needed scrubbing: the whole request ran on-device.' : 'No identifiers detected.'}</div>`) : ''}
            ${state.tab === 'cloud' ? (r.cloudPayload
              ? `<pre class="payload">${highlightPlaceholders(r.cloudPayload)}</pre>`
              : '<div class="empty">Nothing was sent to the cloud.</div>') : ''}
            ${state.tab === 'steps' ? `<ol class="steps">${r.steps.map((s) => `<li>${esc(s.name)} <span class="where ${s.where}">${s.where}</span> <span class="muted">${s.ms} ms${s.source ? ` · ${s.source}` : ''}${s.detail ? ` · ${esc(s.detail)}` : ''}</span></li>`).join('')}</ol>` : ''}
          ` : '<div class="empty">The ledger shows every identifier kept local, the exact payload the cloud received, and where each step ran.</div>'}
        </div>

        <div class="card" style="margin-top:14px">
          <h2>Recent activity</h2>
          ${state.history.length ? `<table><thead><tr><th>Route</th><th>Kept local</th><th>Sent</th><th>Types</th></tr></thead><tbody>
            ${state.history.map((h) => `<tr><td>${h.route === 'LOCAL_RAW' ? 'on-device' : 'scrubbed cloud'}</td><td>${h.uniqueEntities}</td><td>${h.charsSent.toLocaleString()}</td><td class="muted">${Object.keys(h.entityCounts).join(', ') || '–'}</td></tr>`).join('')}
            </tbody></table><div class="muted" style="margin-top:6px">Only counts and types are stored, never values.</div>`
          : '<div class="empty">No runs yet.</div>'}
        </div>
      </div>
    </div>
  </div>`;
  bind();
}

// ---------------------------------------------------------------- events
function bind(): void {
  const doc = $<HTMLTextAreaElement>('#doc');
  doc.addEventListener('input', () => {
    state.doc = doc.value;
    $('#count').textContent = `${state.doc.length.toLocaleString()} chars`;
    setScanLabel('');
    clearTimeout(inputTimer);
    inputTimer = setTimeout(startPrescan, 1200);
  });
  const q = $<HTMLInputElement>('#q');
  q.addEventListener('input', () => { state.question = q.value; });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') void ask(); });

  $('#ask').addEventListener('click', () => void ask());
  $('#clear').addEventListener('click', () => { state.doc = ''; state.run = null; prescanFor = null; prescanLabel = ''; render(); });
  $<HTMLSelectElement>('#sample').addEventListener('change', (e) => {
    const s = SAMPLES.find((x) => x.id === (e.target as HTMLSelectElement).value);
    if (s) { state.doc = s.text; state.question = s.question; state.run = null; prescanLabel = ''; render(); startPrescan(); }
  });
  document.querySelectorAll<HTMLButtonElement>('#policy button').forEach((b) =>
    b.addEventListener('click', () => { state.policy = b.dataset.p as Policy; render(); }));
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) =>
    b.addEventListener('click', () => { state.tab = b.dataset.tab as typeof state.tab; render(); }));
  document.querySelectorAll<HTMLInputElement>('input[data-type]').forEach((cb) =>
    cb.addEventListener('change', () => {
      const t = cb.dataset.type as EntityType;
      state.enabledTypes = cb.checked ? [...new Set([...state.enabledTypes, t])] : state.enabledTypes.filter((x) => x !== t);
    }));
  const terms = $<HTMLTextAreaElement>('#terms');
  terms.addEventListener('input', () => { state.customTerms = terms.value.split('\n').map((s) => s.trim()).filter(Boolean); });
  $('#saveSettings').addEventListener('click', () => void persistSettings());
  document.querySelector('#dl')?.addEventListener('click', () => void downloadNano());
  document.querySelector('#grab')?.addEventListener('click', () => void grabTab());
}

// ---------------------------------------------------------------- on-device pre-scan
// Gemini Nano can take tens of seconds per call on integrated GPUs. Scan the document as soon
// as it arrives, so by the time the user has written a question the slow part is already done.
let prescanFor: { doc: string; promise: Promise<Prescan | null> } | null = null;
let prescanChain: Promise<unknown> = Promise.resolve();
let prescanLabel = '';
let inputTimer: ReturnType<typeof setTimeout> | undefined;

function setScanLabel(text: string): void {
  prescanLabel = text;
  const el = document.querySelector('#scan');
  if (el) el.textContent = text; // targeted update: a full render would steal focus while typing
}

function startPrescan(): void {
  const doc = state.doc;
  if (!models || state.nano !== 'available' || doc.trim().length < 20) { prescanFor = null; setScanLabel(''); return; }
  if (prescanFor?.doc === doc) return;
  const m = models;
  const promise = prescanChain.then(async (): Promise<Prescan | null> => {
    if (state.doc !== doc) return null; // superseded before it started
    setScanLabel('On-device scan running…');
    try {
      await initDeviceModels(m, () => {});
      const result = await prescanDocument(doc, { customTerms: state.customTerms, nanoChunkChars: state.remote?.nanoChunkChars ?? 3000 },
        toPort(m.detector), (d, t) => { if (state.doc === doc) setScanLabel(`On-device scan ${d}/${t}…`); });
      if (state.doc === doc) setScanLabel(`✓ Scanned on-device: ${result.spans.length} found (${(result.ms / 1000).toFixed(1)} s)`);
      persistNanoLimit();
      return result;
    } catch (e) {
      console.warn('[Airlock] pre-scan failed; will scan at ask time', e);
      if (state.doc === doc) setScanLabel('');
      return null;
    }
  });
  prescanChain = promise;
  prescanFor = { doc, promise };
}

async function persistSettings(): Promise<void> {
  if (!svc || !state.uid) { state.error = 'Not signed in: settings kept for this session only.'; render(); return; }
  await saveSettings(svc.db, state.uid, { customTerms: state.customTerms, policy: state.policy, enabledTypes: state.enabledTypes });
  state.error = ''; state.status = 'Settings saved.'; render();
}

async function downloadNano(): Promise<void> {
  if (!models) return;
  state.downloadProgress = 0; render();
  try {
    await initDeviceModels(models, (f) => { state.downloadProgress = f; render(); });
  } catch (e) {
    state.error = `Download failed: ${(e as Error).message}`;
  }
  state.nano = await nanoAvailability();
  state.downloadProgress = null;
  render();
}

async function grabTab(): Promise<void> {
  try {
    const granted = await chrome.permissions.request({ origins: ['<all_urls>'] });
    if (!granted) { state.error = 'Permission needed to read the page.'; render(); return; }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error('No active tab');
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (window.getSelection()?.toString() || document.body.innerText || '').slice(0, 200000),
    });
    state.doc = String(res?.result ?? '');
    prescanLabel = '';
    state.run = null;
    state.error = '';
    render();
    startPrescan();
  } catch (e) {
    state.error = `Could not read tab: ${(e as Error).message}`; render();
  }
}

async function ask(): Promise<void> {
  if (state.busy) return;
  state.error = '';
  if (!state.doc.trim() || !state.question.trim()) { state.error = 'Add a document and a question.'; render(); return; }
  if (!models || !state.remote) { state.error = state.setupError || 'Firebase not initialised.'; render(); return; }
  state.busy = true; state.status = 'Starting…'; render();

  // ONLY_ON_DEVICE calls throw until initializeDeviceModel() has run (on a user gesture).
  let nanoReady = false;
  let nanoInitError = '';
  if (state.nano === 'available') {
    try { await initDeviceModels(models, () => {}); nanoReady = true; }
    catch (e) {
      nanoInitError = (e as Error).message || String(e);
      console.warn('[Airlock] on-device init failed; continuing with regex + scrubbed cloud', e);
    }
  } else if (state.nano === 'downloadable') {
    void downloadNano(); // start the one-time download; this run uses regex + scrubbed cloud
  }

  try {
    // Only wait for the pre-scan when this request will actually go to the cloud.
    const total = state.doc.length + state.question.length;
    const willUseCloud = navigator.onLine &&
      (state.policy === 'always-cloud' || (state.policy === 'auto' && total > state.remote.maxLocalChars));
    let prescan: Prescan | null = null;
    if (nanoReady && willUseCloud) {
      if (!prescanFor || prescanFor.doc !== state.doc) startPrescan();
      if (prescanFor?.doc === state.doc) {
        state.status = 'Finishing on-device scan…'; render();
        prescan = await prescanFor.promise;
      }
    }
    const run = await runAirlock(state.doc, state.question, {
      policy: state.policy,
      enabledTypes: state.enabledTypes,
      customTerms: state.customTerms,
      maxLocalChars: state.remote.maxLocalChars,
      nanoChunkChars: state.remote.nanoChunkChars,
    }, {
      detector: nanoReady ? toPort(models.detector) : null,
      localAnswer: nanoReady ? toPort(models.localAnswer) : null,
      cloudAnswer: toPort(models.cloudAnswer),
      isOnline: () => navigator.onLine,
      prescan,
      onStatus: (s) => { state.status = s; const el = document.querySelector('.status'); if (el) el.textContent = s; },
    });
    if (nanoInitError) {
      // Make a degraded run impossible to miss: names/addresses are only caught by Nano.
      run.steps.unshift({ name: 'Gemini Nano init', where: 'device', ms: 0, detail: `FAILED: ${nanoInitError}` });
      state.error = `On-device model failed to start (${nanoInitError}). Only regex detection ran, so names and addresses were NOT scrubbed.`;
    }
    const skipped = run.steps.find((st) => st.name === 'Gemini Nano entity extraction' && st.detail?.startsWith('skipped'));
    if (!nanoInitError && skipped && run.route === 'CLOUD_SCRUBBED') {
      state.error = `On-device entity extraction ${skipped.detail}. Only regex detection ran, so names and addresses were NOT scrubbed.`;
    }
    persistNanoLimit();
    state.run = run;
    state.tab = run.route === 'LOCAL_RAW' ? 'steps' : 'local';
    state.status = '';
    if (svc && state.uid) {
      saveRun(svc.db, state.uid, run)
        .then(() => recentRuns(svc!.db, state.uid!))
        .then((h) => { state.history = h; render(); })
        .catch((e) => console.warn('[Airlock] ledger write failed', e));
    }
  } catch (e) {
    state.error = e instanceof AirlockError ? e.message : `Error: ${(e as Error).message}`;
    state.status = '';
  } finally {
    state.busy = false;
    render();
  }
}

// ---------------------------------------------------------------- boot
const NANO_LIMIT_KEY = 'airlock.nanoMaxChars';
function restoreNanoLimit(): void {
  try {
    const v = Number(localStorage.getItem(NANO_LIMIT_KEY));
    if (v > 0) nanoLimit.maxChars = v;
  } catch { /* storage unavailable */ }
}
function persistNanoLimit(): void {
  try {
    if (Number.isFinite(nanoLimit.maxChars)) localStorage.setItem(NANO_LIMIT_KEY, String(nanoLimit.maxChars));
  } catch { /* storage unavailable */ }
}

async function boot(): Promise<void> {
  restoreNanoLimit();
  render();
  window.addEventListener('online', () => { state.online = true; render(); });
  window.addEventListener('offline', () => { state.online = false; render(); });

  state.nano = await nanoAvailability();
  try {
    svc = initFirebase();
    state.remote = await loadRemoteSettings(svc.rc);
    state.enabledTypes = state.remote.enabledTypes;
    models = createModels(svc.app, state.remote);
    const user = await svc.user;
    if (user) {
      state.uid = user.uid;
      const saved = await loadSettings(svc.db, user.uid).catch(() => null);
      if (saved) {
        state.customTerms = saved.customTerms ?? [];
        state.policy = saved.policy ?? 'auto';
        if (saved.enabledTypes?.length) state.enabledTypes = saved.enabledTypes;
      }
      state.history = await recentRuns(svc.db, user.uid).catch(() => []);
    }
  } catch (e) {
    state.setupError = (e as Error).message;
  }
  render();

  // Context-menu hand-off from the extension service worker.
  if (isExtension && chrome.storage?.session) {
    const take = (v: { text?: string } | undefined) => {
      if (v?.text) { state.doc = v.text; state.run = null; prescanLabel = ''; render(); startPrescan(); void chrome.storage.session.remove('airlockIncoming'); }
    };
    chrome.storage.session.get('airlockIncoming').then((r) => take(r.airlockIncoming as { text?: string }));
    chrome.storage.session.onChanged.addListener((c) => take(c.airlockIncoming?.newValue as { text?: string }));
  }
}

void boot();
