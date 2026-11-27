import {
  addDoc, collection, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, type Firestore,
} from 'firebase/firestore';
import type { AirlockRun, EntityType, Policy } from './pipeline/types';

/**
 * What we persist to Firestore is METADATA ONLY: counts per entity type, sizes, route.
 * Sensitive values and placeholders' real contents are never written anywhere.
 */
export interface LedgerRecord {
  createdAt?: unknown;
  route: AirlockRun['route'];
  reason: string;
  entityCounts: Partial<Record<EntityType, number>>;
  uniqueEntities: number;
  charsSent: number;
  charsKeptLocal: number;
  detectors: string[];
  leakCheckPassed: boolean;
}

export interface UserSettings {
  customTerms: string[];
  policy: Policy;
  enabledTypes?: EntityType[];
}

export function toRecord(run: AirlockRun): LedgerRecord {
  const entityCounts: Partial<Record<EntityType, number>> = {};
  for (const e of run.entries) entityCounts[e.type] = (entityCounts[e.type] ?? 0) + Math.max(1, e.occurrences);
  return {
    route: run.route,
    reason: run.reason,
    entityCounts,
    uniqueEntities: run.entries.length,
    charsSent: run.charsSent,
    charsKeptLocal: run.charsKeptLocal,
    detectors: run.detectors,
    leakCheckPassed: run.leakCheckPassed,
  };
}

export async function saveRun(db: Firestore, uid: string, run: AirlockRun): Promise<void> {
  await addDoc(collection(db, 'users', uid, 'ledger'), { ...toRecord(run), createdAt: serverTimestamp() });
}

export async function recentRuns(db: Firestore, uid: string, n = 10): Promise<LedgerRecord[]> {
  const snap = await getDocs(query(collection(db, 'users', uid, 'ledger'), orderBy('createdAt', 'desc'), limit(n)));
  return snap.docs.map((d) => d.data() as LedgerRecord);
}

export async function loadSettings(db: Firestore, uid: string): Promise<UserSettings | null> {
  const snap = await getDoc(doc(db, 'users', uid, 'settings', 'profile'));
  return snap.exists() ? (snap.data() as UserSettings) : null;
}

export async function saveSettings(db: Firestore, uid: string, s: UserSettings): Promise<void> {
  await setDoc(doc(db, 'users', uid, 'settings', 'profile'), s, { merge: true });
}
