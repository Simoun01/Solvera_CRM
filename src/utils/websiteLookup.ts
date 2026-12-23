import type { Contact, Lead } from '../types';
import { apiFetch } from './api';

export interface FoundEmail {
  email: string;
  source: string;
  /** 50+ means the email belongs to the facility's own domain. */
  score: number;
}

export interface FoundLine {
  role: string;
  phone: string;
  email: string;
  isCaseManagement: boolean;
  source: string;
}

export interface WebsiteLookupResult {
  emails: FoundEmail[];
  contacts: FoundLine[];
  pagesChecked: number;
  error?: string;
}

export async function lookupWebsite(website: string): Promise<WebsiteLookupResult> {
  const res = await apiFetch('/api/leads/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ website }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<WebsiteLookupResult>;
  if (!res.ok) throw new Error(data.error || `Lookup failed (HTTP ${res.status}).`);
  return {
    emails: data.emails ?? [],
    contacts: data.contacts ?? [],
    pagesChecked: data.pagesChecked ?? 0,
    error: data.error,
  };
}

const digits = (phone: string) => phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

/**
 * The email worth filling in automatically: a role inbox on the facility's
 * own domain (admissions@, referrals@, info@ score 70+), or its only address.
 * Individual staff addresses are left for a person to choose.
 */
export function bestEmail(result: WebsiteLookupResult): string {
  return bestEmailEntry(result)?.email ?? '';
}

/** bestEmail with the page it was found on. */
export function bestEmailEntry(result: WebsiteLookupResult): FoundEmail | undefined {
  const ownDomain = result.emails.filter((e) => e.score >= 50);
  const roleInbox = ownDomain.find((e) => e.score >= 70);
  if (roleInbox) return roleInbox;
  return ownDomain.length === 1 ? ownDomain[0] : undefined;
}

const LOOKUP_BLOCK = /\n*\[Website lookup [^\]\n]*\]\n(?:.*\n)*?Source: .*(?:\n|$)/g;

/**
 * Applies a lookup to a contact. Only fills a direct phone that is empty or
 * just the main line, and writes everything found into the notes so a person
 * can check it. The facility email is set on the lead (see bestEmail), so the
 * contact's own email stays free for the case manager's personal address.
 */
export function applyLookupToContact(
  contact: Contact,
  lead: Lead,
  result: WebsiteLookupResult,
  now = new Date(),
): Contact {
  const next: Contact = { ...contact, webLookupAt: now.toISOString() };
  if (result.error && result.pagesChecked === 0) return next;

  const caseLine = result.contacts.find((c) => c.isCaseManagement && c.phone);
  const directIsMainLine =
    !contact.directPhone.trim() || digits(contact.directPhone) === digits(lead.phone);
  if (caseLine && directIsMainLine) next.directPhone = caseLine.phone;

  // A new check replaces the previous findings rather than adding a copy
  const notes = contact.notes
    .replace(LOOKUP_BLOCK, '\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  next.notes = notes;
  const noteLines: string[] = [];
  if (result.emails.length > 0) {
    noteLines.push(`Emails: ${result.emails.slice(0, 3).map((e) => e.email).join(', ')}`);
  }
  for (const line of result.contacts.slice(0, 4)) {
    noteLines.push(`${line.role}: ${[line.phone, line.email].filter(Boolean).join(' · ')}`);
  }
  if (noteLines.length > 0) {
    const date = now.toLocaleDateString('en-US', { dateStyle: 'medium' });
    const sources = [
      ...new Set([...result.emails.slice(0, 3), ...result.contacts.slice(0, 4)].map((x) => x.source)),
    ];
    const block = [`[Website lookup ${date}]`, ...noteLines, `Source: ${sources.join(' , ')}`].join('\n');
    next.notes = [notes, block].filter(Boolean).join('\n\n');
  }
  next.updatedAt = now.toISOString();
  return next;
}
