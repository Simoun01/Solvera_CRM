import type { Contact, Lead } from '../types';
import { apiFetch } from './api';
import { mainPerson, RELEVANT_POSITION, savePeople } from './people';

export interface HunterEmail {
  email: string;
  name: string;
  position: string;
  type: string;
  /** Hunter's 0–100 confidence that the address is right. */
  confidence: number;
  /** Hunter's own check: valid, accept_all, unknown, ... */
  status: string;
  source: string;
}

export interface HunterResult {
  kind: 'domain' | 'person';
  domain: string;
  person?: string;
  emails: HunterEmail[];
}

export interface HunterStatus {
  configured: boolean;
  creditsLeft: number | null;
}

/** Fills an email automatically only at this confidence or higher. */
export const MIN_CONFIDENCE = 70;

export async function getHunterStatus(): Promise<HunterStatus> {
  try {
    const res = await apiFetch('/api/leads/hunter');
    if (!res.ok) return { configured: false, creditsLeft: null };
    return (await res.json()) as HunterStatus;
  } catch {
    return { configured: false, creditsLeft: null };
  }
}

export async function runHunter(lead: Lead, contact: Contact): Promise<HunterResult> {
  // A named case manager gets a person search; otherwise search the domain
  const body = contact.caseManagerName.trim()
    ? { action: 'person', website: lead.website, name: contact.caseManagerName }
    : { action: 'domain', website: lead.website };
  const res = await apiFetch('/api/leads/hunter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<HunterResult> & { error?: string };
  if (!res.ok) throw new Error(data.error || `Hunter lookup failed (HTTP ${res.status}).`);
  return { kind: data.kind ?? 'domain', domain: data.domain ?? '', person: data.person, emails: data.emails ?? [] };
}

export function bestHunterEmail(result: HunterResult): HunterEmail | undefined {
  return result.emails.find((e) => e.confidence >= MIN_CONFIDENCE && e.status !== 'invalid');
}

const HUNTER_BLOCK = /\n*\[Hunter\.io [^\]\n]*\][^\n]*\n(?:.*\n)*?Source: .*(?:\n|$)/g;

/** A confident shared inbox (info@, admissions@) from a domain search: the facility email. */
export function hunterFacilityEmail(result: HunterResult): string {
  return hunterFacilityEmailEntry(result)?.email ?? '';
}

export function hunterFacilityEmailEntry(result: HunterResult): HunterEmail | undefined {
  if (result.kind !== 'domain') return undefined;
  return result.emails.find(
    (e) => e.type === 'generic' && e.confidence >= MIN_CONFIDENCE && e.status !== 'invalid',
  );
}

/**
 * Person search: fills the case manager's empty email with a confident match.
 * Domain search: saves named staff in relevant roles to the facility's list.
 * Every result is listed in the notes.
 */
export function applyHunterToContact(contact: Contact, result: HunterResult, now = new Date()): Contact {
  let next: Contact = { ...contact, hunterLookupAt: now.toISOString(), updatedAt: now.toISOString() };
  const best = bestHunterEmail(result);
  if (result.kind === 'person' && best) {
    if (!contact.email.trim()) next.email = best.email;
    const main = mainPerson(contact);
    if (main && !main.email) {
      next.people = (next.people ?? []).map((p) =>
        p.id === main.id ? { ...p, email: best.email, emailSource: best.source || undefined } : p,
      );
    }
  }
  if (result.kind === 'domain') {
    next = savePeople(
      next,
      result.emails
        .filter((e) => e.type !== 'generic' && e.name && RELEVANT_POSITION.test(e.position) && e.confidence >= MIN_CONFIDENCE)
        .map((e) => ({
          name: e.name,
          title: e.position,
          email: e.email,
          emailSource: e.source || undefined,
          phone: '',
          source: 'Hunter.io' as const,
        })),
      now,
    );
  }

  const date = now.toLocaleDateString('en-US', { dateStyle: 'medium' });
  const heading =
    result.kind === 'person'
      ? `[Hunter.io ${date}] Email search for ${result.person} at ${result.domain}:`
      : `[Hunter.io ${date}] Emails known at ${result.domain}:`;
  const lines = result.emails.length
    ? result.emails.slice(0, 6).map((e) =>
        `- ${[e.email, e.name, e.position, `${e.confidence}% confidence`, e.status].filter(Boolean).join(' · ')}`,
      )
    : ['- No email found'];
  const block = [heading, ...lines, 'Source: https://hunter.io'].join('\n');
  const notes = contact.notes.replace(HUNTER_BLOCK, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
  next.notes = [notes, block].filter(Boolean).join('\n\n');
  return next;
}
