import type {
  CallRecord,
  CallSummary,
  Contact,
  ContactStatus,
  Lead,
  SolveraLocation,
} from '../types';
import { SOLVERA_ADDRESS, SOLVERA_FALLBACK_COORDS } from './geo';

const KEYS = {
  LEADS: 'solvera_leads_v1',
  CONTACTS: 'solvera_contacts_v1',
  CALLS: 'solvera_calls_v1',
  OVERPASS_CACHE: 'solvera_overpass_cache_v1',
  NOMINATIM: 'solvera_nominatim_v1',
} as const;

const OVERPASS_TTL_MS = 30 * 60 * 1000; // 30 minutes fair-use cache
const MAX_STORED_AUDIO_DATA_URL_BYTES = 2_400_000; // ~2.4MB safe localStorage ceiling

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson<T>(key: string, value: T): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

// Earlier versions pre-filled four made-up contacts and one sample call.
// Each sample contact is listed with its original timestamp: any edit changes
// it, and an edited contact is the user's own work, so it is kept.
const SAMPLE_CONTACT_TIMESTAMPS: Record<string, string> = {
  'seed-bellflower-behavioral': '2026-12-15T10:30:00.000Z',
  'seed-kaiser-downey': '2026-12-16T14:15:00.000Z',
  'seed-lakewood-regional': '2026-12-14T16:40:00.000Z',
  'seed-cerritos-rehab': '2026-12-17T09:00:00.000Z',
};
const SAMPLE_CALL_ID = 'call-seed-1';

export function removeSampleRecords(data: {
  leads: Lead[];
  contacts: Contact[];
  calls: CallRecord[];
}): { leads: Lead[]; contacts: Contact[]; calls: CallRecord[] } {
  const contacts = data.contacts.filter(
    (c) =>
      !(c.leadId in SAMPLE_CONTACT_TIMESTAMPS) ||
      SAMPLE_CONTACT_TIMESTAMPS[c.leadId] !== c.updatedAt,
  );
  const keptIds = new Set(contacts.map((c) => c.leadId));
  return {
    leads: data.leads.filter(
      (l) => !(l.id in SAMPLE_CONTACT_TIMESTAMPS) || keptIds.has(l.id),
    ),
    contacts,
    calls: data.calls.filter((c) => c.id !== SAMPLE_CALL_ID),
  };
}

function readList<T>(key: string): T[] {
  const existing = safeReadJson<T[] | null>(key, null);
  return Array.isArray(existing) ? existing : [];
}

/** Loads saved leads, contacts and calls, without the old sample records. */
export function loadSavedData(): {
  leads: Lead[];
  contacts: Contact[];
  calls: CallRecord[];
} {
  return removeSampleRecords({
    leads: readList<Lead>(KEYS.LEADS),
    contacts: readList<Contact>(KEYS.CONTACTS),
    calls: readList<CallRecord>(KEYS.CALLS),
  });
}

export function saveLeads(leads: Lead[]): void {
  safeWriteJson(KEYS.LEADS, leads);
}

export function saveContacts(contacts: Contact[]): void {
  safeWriteJson(KEYS.CONTACTS, contacts);
}

export function saveCalls(calls: CallRecord[]): void {
  const ok = safeWriteJson(KEYS.CALLS, calls);
  if (!ok) {
    // If localStorage quota is tight due to large audio data URLs, strip older audio data URLs while keeping transcripts & summaries
    const trimmed = calls.map((call, idx) =>
      idx > 1 && call.audioUrl.startsWith('data:')
        ? { ...call, audioUrl: '' }
        : call,
    );
    safeWriteJson(KEYS.CALLS, trimmed);
  }
}

export function loadSolveraLocation(): SolveraLocation {
  return safeReadJson<SolveraLocation>(KEYS.NOMINATIM, {
    address: SOLVERA_ADDRESS,
    lat: SOLVERA_FALLBACK_COORDS.lat,
    lng: SOLVERA_FALLBACK_COORDS.lng,
    verifiedByNominatim: false,
  });
}

export function saveSolveraLocation(location: SolveraLocation): void {
  safeWriteJson(KEYS.NOMINATIM, location);
}

interface CachedOverpassEntry {
  timestamp: number;
  leads: Lead[];
}

export function getCachedOverpassLeads(cacheKey: string): Lead[] | null {
  const cache = safeReadJson<Record<string, CachedOverpassEntry>>(
    KEYS.OVERPASS_CACHE,
    {},
  );
  const entry = cache[cacheKey];
  if (!entry) return null;
  if (Date.now() - entry.timestamp > OVERPASS_TTL_MS) {
    return null;
  }
  return entry.leads;
}

export function setCachedOverpassLeads(cacheKey: string, leads: Lead[]): void {
  const cache = safeReadJson<Record<string, CachedOverpassEntry>>(
    KEYS.OVERPASS_CACHE,
    {},
  );
  const now = Date.now();
  // Prune expired entries so cache stays small
  const pruned: Record<string, CachedOverpassEntry> = {};
  for (const [k, v] of Object.entries(cache)) {
    if (now - v.timestamp <= OVERPASS_TTL_MS) {
      pruned[k] = v;
    }
  }
  pruned[cacheKey] = { timestamp: now, leads };
  safeWriteJson(KEYS.OVERPASS_CACHE, pruned);
}

export function addLeadToContactsState(
  leads: Lead[],
  contacts: Contact[],
  lead: Lead,
): { leads: Lead[]; contacts: Contact[]; alreadyExists: boolean } {
  const existingLead = leads.find((l) => l.id === lead.id);
  const existingContact = contacts.find((c) => c.leadId === lead.id);

  if (existingLead && existingContact) {
    return { leads, contacts, alreadyExists: true };
  }

  const nextLeads = existingLead
    ? leads.map((l) => (l.id === lead.id ? lead : l))
    : [lead, ...leads];

  const nextContacts = existingContact
    ? contacts
    : [
        {
          leadId: lead.id,
          caseManagerName: '',
          title: 'Case Manager / Discharge Planner',
          directPhone: lead.phone || '',
          email: lead.email || '',
          status: 'New' as ContactStatus,
          notes: '',
          updatedAt: new Date().toISOString(),
        },
        ...contacts,
      ];

  return { leads: nextLeads, contacts: nextContacts, alreadyExists: false };
}

/** Adds many leads at once; the first lead ends up at the top of the list. */
export function addLeadsToContactsState(
  leads: Lead[],
  contacts: Contact[],
  newLeads: Lead[],
): { leads: Lead[]; contacts: Contact[]; addedIds: string[] } {
  let state = { leads, contacts };
  const addedIds: string[] = [];
  for (const lead of [...newLeads].reverse()) {
    const next = addLeadToContactsState(state.leads, state.contacts, lead);
    if (!next.alreadyExists) addedIds.push(lead.id);
    state = next;
  }
  return { ...state, addedIds: addedIds.reverse() };
}

export function applyCallSummaryToContact(
  contacts: Contact[],
  contactId: string,
  summary: CallSummary,
): Contact[] {
  return contacts.map((contact) => {
    if (contact.leadId !== contactId) return contact;

    const nextName =
      contact.caseManagerName.trim() ||
      (summary.caseManagerName && summary.caseManagerName !== 'Not stated'
        ? summary.caseManagerName
        : '');

    const nextTitle =
      contact.title.trim() &&
      contact.title !== 'Case Manager / Discharge Planner'
        ? contact.title
        : summary.caseManagerTitle && summary.caseManagerTitle !== 'Not stated'
          ? summary.caseManagerTitle
          : contact.title;

    const nextStatus =
      summary.isPotentialReferralSource === 'Yes' &&
      (contact.status === 'New' || contact.status === 'Contacted')
        ? 'Follow-up'
        : contact.status === 'New'
          ? 'Contacted'
          : contact.status;

    const summaryNote = `[AI Call Summary] ${summary.threeSentenceSummary}${
      summary.nextAction ? ` Next action: ${summary.nextAction}.` : ''
    }`;

    const updatedNotes = contact.notes.includes(summary.threeSentenceSummary)
      ? contact.notes
      : [contact.notes.trim(), summaryNote].filter(Boolean).join('\n\n');

    return {
      ...contact,
      caseManagerName: nextName,
      title: nextTitle,
      status: nextStatus,
      notes: updatedNotes,
      updatedAt: new Date().toISOString(),
    };
  });
}

export async function blobToPersistableAudioUrl(blob: Blob): Promise<string> {
  if (blob.size <= MAX_STORED_AUDIO_DATA_URL_BYTES) {
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          resolve(URL.createObjectURL(blob));
        }
      };
      reader.onerror = () => resolve(URL.createObjectURL(blob));
      reader.readAsDataURL(blob);
    });
  }
  return URL.createObjectURL(blob);
}

export function blobToBase64Payload(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        const commaIdx = reader.result.indexOf(',');
        resolve(commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result);
      } else {
        reject(new Error('Could not encode audio recording.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed reading audio blob.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Puts back contacts removed by a reset (Undo). Restored records go back on
 * top in their original order; anything re-added since the reset is kept as is.
 */
export function restoreContactsState(
  leads: Lead[],
  contacts: Contact[],
  removed: { leads: Lead[]; contacts: Contact[] },
): { leads: Lead[]; contacts: Contact[] } {
  const leadIds = new Set(leads.map((l) => l.id));
  const contactIds = new Set(contacts.map((c) => c.leadId));
  return {
    leads: [...removed.leads.filter((l) => !leadIds.has(l.id)), ...leads],
    contacts: [...removed.contacts.filter((c) => !contactIds.has(c.leadId)), ...contacts],
  };
}
