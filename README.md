# Airlock

**A privacy firewall between your data and cloud AI.** Gemini Nano removes identifiers from your document on your device. The cloud model only sees placeholders like `[PERSON_1]`, and the real values are restored locally.

Built on **Firebase AI Logic hybrid inference**. Ships as a **Chrome side-panel extension** and a **web app** from one codebase.

![license](https://img.shields.io/badge/license-Apache--2.0-blue) ![platform](https://img.shields.io/badge/platform-Chrome%20139%2B%20desktop-green) ![tests](https://img.shields.io/badge/tests-51%20passing-brightgreen)

---

## Why

Hospitals, banks, companies and colleges often ban pasting data into AI tools. The documents people most need help with are exactly the ones they can't paste: discharge summaries, bank statements, HR letters, contracts. On-device models are private but small and not on every machine. Cloud models are capable but see everything.

Airlock gets cloud-level answers without the cloud learning **who** the document is about.

## How it works

```
           ┌──────────────── YOUR DEVICE ────────────────┐              ┌──── CLOUD ─────┐
document ─▶│ 1. Regex + checksum detectors (Aadhaar,     │              │                │
question   │    PAN, cards, IFSC, UPI, phones, MRN…)     │              │                │
           │ 2. Gemini Nano entity extraction            │  scrubbed    │  Gemini via    │
           │    (ONLY_ON_DEVICE + JSON schema)           │─────────────▶│  Firebase AI   │
           │ 3. Vault: value → [TYPE_n], scrub, verify   │  text only   │  Logic         │
           │    (leak check blocks the send on failure)  │              │ (ONLY_IN_CLOUD)│
answer  ◀──│ 5. Rehydrate placeholders → real values     │◀─────────────│ 4. reasons     │
           └─────────────────────────────────────────────┘              └────────────────┘
   Offline, or small enough for Nano?  →  answered fully on-device, 0 bytes sent.
```

### Three models, three lanes

`PREFER_ON_DEVICE` falls back to the cloud **with the same input**. For sensitive text, that silent fallback is a leak. So Airlock pins each model to one lane and controls the fallback itself:

| Model | Inference mode | Sees raw text? | Job |
|---|---|---|---|
| `detector` | `ONLY_ON_DEVICE` + `responseConstraint` | yes, on device only | find names, addresses, IDs, DOB, health terms |
| `localAnswer` | `ONLY_ON_DEVICE` | yes, on device only | answer offline / short documents |
| `cloudAnswer` | `ONLY_IN_CLOUD` | **never** | reason over scrubbed text, long documents |

The fallback path is **always scrubbed, never raw**:

- **Auto**: on-device if it fits; otherwise scrub and send to the cloud. If the cloud is unreachable, answer on-device.
- **Scrubbed cloud**: always scrub, then use the stronger cloud model.
- **Local only**: nothing ever leaves the device.

### De-identification, not de-information

By default Airlock removes **who** (names, IDs, contacts, addresses, DOB, account numbers) and keeps **what** (diagnoses, medicines, amounts, merchants), in the style of HIPAA Safe Harbor. That way the cloud can still explain a diagnosis or categorise spending. `HEALTH` and `ORG` redaction can be switched on through Remote Config.

## Features

- **Two-layer detection**:
  - Deterministic rules with checksum validation (Verhoeff for Aadhaar, Luhn for cards) plus PAN, IFSC, UPI, phone, account numbers, MRN/UHID/ABHA and DOB.
  - Gemini Nano with JSON-schema-constrained output. Every entity Nano returns must appear verbatim in the source, so hallucinations are discarded.
- **Consistent vault**: one placeholder per value, across spacing and case variants. Every occurrence is scrubbed. The question is scrubbed too.
- **Leak check**: the exact outgoing payload is re-scanned, and any residual match blocks the send.
- **Inference-source verification**: every step records the SDK's `inferenceSource`. A detector reporting `in_cloud` aborts the run.
- **Privacy Ledger**: shows the identifiers kept on device, the exact payload the cloud received, and a per-step timeline (device vs cloud, with timings).
- **Chrome extension**: side panel, "Use current tab", and a right-click **Ask Airlock about this (private)** on any selection.
- **Offline mode**: switches to on-device answering automatically.
- **Pre-scan**: Gemini Nano scans a document as soon as it's loaded, before you ask anything. On slower integrated GPUs, its latency is hidden behind the time you spend typing the question.

### Firebase products

| Product | Use |
|---|---|
| **AI Logic** | Hybrid inference: three lane-pinned models, structured output, `initializeDeviceModel`, `inferenceSource` (`src/firebase.ts`, called from `src/main.ts` via `runAirlock`) |
| **App Check** | Required by AI Logic. reCAPTCHA Enterprise on web; debug token in the extension |
| **Authentication** | Anonymous sign-in |
| **Firestore** | User settings, plus a **metadata-only** ledger (counts and types, never values). Security rules enforce the record shape |
| **Remote Config** | Redaction policy, cloud model, routing thresholds |
| **Hosting** | Web app |

## Getting started

**Requirements:**
- Node.js 24+.
- Firebase CLI (`npm i -g firebase-tools`).
- Chrome 139+ on desktop, with `chrome://flags/#prompt-api-multimodal-input` (older builds: `#prompt-api-for-gemini-nano-multimodal-input`) enabled.
- Hardware that meets Chrome's Gemini Nano requirements. Check at `chrome://on-device-internals`.

Without Nano, Airlock still runs using regex detection and the scrubbed cloud path.

**1. Firebase project.** Create a project and register a Web app. Then:
- **AI Logic** → Get started → Gemini Developer API.
- **App Check** → register the app (reCAPTCHA Enterprise) → *Manage debug tokens* → add a UUID token.
- **Authentication** → enable **Anonymous**.
- **Firestore** → create a database.

**2. Configure, test, run:**

```bash
npm install
cp .env.example .env        # fill in VITE_FIREBASE_* and VITE_APPCHECK_DEBUG_TOKEN
npm test                    # 51 unit tests
npm run dev                 # http://localhost:5173
firebase use --add
firebase deploy --only firestore:rules,remoteconfig
```

**3. Chrome extension:**

```bash
npm run build
```

Open `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select `dist/`. Click the Airlock icon to open the side panel, and download Gemini Nano when prompted. The download happens once.

**4. Web app:** `npm run deploy` (build, then Hosting, Firestore rules and Remote Config).

## Project structure

```
src/
  pipeline/                # privacy core: pure TypeScript, no Firebase imports, fully unit-tested
    regexDetectors.ts      # deterministic detectors + custom terms
    validators.ts          # Verhoeff (Aadhaar), Luhn (cards)
    nanoDetector.ts        # on-device extraction prompt, JSON schema, grounding, chunking
    vault.ts               # placeholders, scrub, rehydrate, leak check
    airlock.ts             # routing: policy → detect → scrub → verify → cloud → rehydrate
    types.ts
  firebase.ts              # App Check, Auth, Firestore, Remote Config, AI Logic models
  ledger.ts                # metadata-only Firestore persistence
  main.ts, styles.css      # UI
  samples.ts               # fictional demo documents
  extension/background.ts  # MV3 service worker (context menu → side panel)
public/manifest.json       # extension manifest
tests/                     # vitest
firestore.rules  remoteconfig.template.json  firebase.json
```

## Limitations

- Detection recall is not 100%. Fixed-format IDs are reliable. Free-text names and addresses depend on Gemini Nano, and regex-only mode misses them. Airlock reduces risk; it is not a compliance guarantee.
- Regex rules cover Indian identifiers plus global email, phone and cards. Other locales need new rules in `regexDetectors.ts`.
- Rehydration relies on the cloud model keeping placeholders intact. Unknown placeholders are left visible rather than guessed.

## License

[Apache-2.0](LICENSE)
