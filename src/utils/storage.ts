import type {
  CallRecord,
  CallSummary,
  Contact,
  ContactStatus,
  Lead,
  SolveraLocation,
} from '../types';
import { SEEDED_CALLS, SEEDED_CONTACTS, getSeededLeads } from '../data/seedData';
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

export function loadSavedLeads(): Lead[] {
  const existing = safeReadJson<Lead[] | null>(KEYS.LEADS, null);
  if (existing && Array.isArray(existing)) {
    return existing;
  }
  const seeded = getSeededLeads();
  safeWriteJson(KEYS.LEADS, seeded);
  return seeded;
}

export function saveLeads(leads: Lead[]): void {
  safeWriteJson(KEYS.LEADS, leads);
}

export function loadContacts(): Contact[] {
  const existing = safeReadJson<Contact[] | null>(KEYS.CONTACTS, null);
  if (existing && Array.isArray(existing)) {
    return existing;
  }
  safeWriteJson(KEYS.CONTACTS, SEEDED_CONTACTS);
  return SEEDED_CONTACTS;
}

export function saveContacts(contacts: Contact[]): void {
  safeWriteJson(KEYS.CONTACTS, contacts);
}

export function loadCalls(): CallRecord[] {
  const existing = safeReadJson<CallRecord[] | null>(KEYS.CALLS, null);
  if (existing && Array.isArray(existing)) {
    return existing;
  }
  safeWriteJson(KEYS.CALLS, SEEDED_CALLS);
  return SEEDED_CALLS;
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
          email: '',
          status: 'New' as ContactStatus,
          notes: '',
          updatedAt: new Date().toISOString(),
        },
        ...contacts,
      ];

  return { leads: nextLeads, contacts: nextContacts, alreadyExists: false };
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
