import type { Contact } from '../types';
import { apiFetch } from './api';
import { savePeople } from './people';

export interface RegisteredPerson {
  npi: string;
  name: string;
  credential: string;
  role: string;
  phone: string;
  /** YYYY-MM-DD: when the person last updated their NPI record. */
  lastUpdated: string;
  source: string;
}

export interface PeopleLookupResult {
  people: RegisteredPerson[];
  error?: string;
}

export async function findPeople(address: string): Promise<PeopleLookupResult> {
  const res = await apiFetch('/api/leads/people', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<PeopleLookupResult>;
  if (!res.ok) throw new Error(data.error || `Lookup failed (HTTP ${res.status}).`);
  return { people: data.people ?? [], error: data.error };
}

export const STALE_AFTER_YEARS = 3;

export function isStale(person: RegisteredPerson, now = new Date()): boolean {
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - STALE_AFTER_YEARS);
  return !person.lastUpdated || person.lastUpdated < cutoff.toISOString().slice(0, 10);
}

export function personLabel(person: RegisteredPerson): string {
  return person.credential ? `${person.name}, ${person.credential}` : person.name;
}

const PEOPLE_BLOCK = /\n*\[NPI Registry [^\]\n]*\][^\n]*\n(?:.*\n)*?Source: .*(?:\n|$)/g;

/**
 * Applies a lookup: fills an empty case manager with the best recent match,
 * and lists everyone found in the notes (replacing an earlier list).
 */
export function applyPeopleToContact(
  contact: Contact,
  result: PeopleLookupResult,
  now = new Date(),
): Contact {
  let next: Contact = { ...contact, peopleLookupAt: now.toISOString() };
  if (result.people.length === 0) return next;

  // Everyone with a recent record is saved to the facility's list to confirm
  next = savePeople(
    next,
    result.people
      .filter((p) => !isStale(p, now))
      .map((p) => ({
        name: personLabel(p),
        title: p.role,
        email: '',
        phone: p.phone,
        source: 'NPI Registry' as const,
        npi: p.npi,
        lastUpdated: p.lastUpdated,
      })),
    now,
  );

  const best = result.people.find((p) => !isStale(p, now));
  if (!contact.caseManagerName.trim() && best) {
    next.caseManagerName = personLabel(best);
    next.title = `${best.role} (NPI Registry — confirm on call)`;
  }

  const date = now.toLocaleDateString('en-US', { dateStyle: 'medium' });
  const lines = result.people.slice(0, 8).map((p) => {
    const parts = [personLabel(p), p.role, p.phone, `updated ${p.lastUpdated}${isStale(p, now) ? ' (may have left)' : ''}`];
    return `- ${parts.filter(Boolean).join(' · ')}`;
  });
  const block = [
    `[NPI Registry ${date}] Social workers / case managers registered at this address:`,
    ...lines,
    'Source: https://npiregistry.cms.hhs.gov',
  ].join('\n');
  const notes = contact.notes
    .replace(PEOPLE_BLOCK, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  next.notes = [notes, block].filter(Boolean).join('\n\n');
  next.updatedAt = now.toISOString();
  return next;
}
