import type { Contact, Lead, SentRecord } from '../types';
import { isMainConfirmed } from './people';

export type SentState = 'new' | 'updated' | 'sent';

/** The details the client cares about, as they were when last sent. */
function snapshot(lead: Lead, contact: Contact): SentRecord['snapshot'] {
  return {
    name: contact.caseManagerName.trim(),
    email: contact.email.trim().toLowerCase(),
    facilityEmail: (lead.email ?? '').trim().toLowerCase(),
    phone: (contact.directPhone || lead.phone).replace(/\D/g, ''),
    confirmed: isMainConfirmed(contact),
  };
}

/** A label like "2026-12-24 15:10" that names one export (no commas, so it works as a GHL tag). */
export function batchLabel(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/** What was found since the contact was last sent; empty when nothing new. */
export function changesSinceSent(lead: Lead, contact: Contact): string[] {
  const sent = contact.sent;
  if (!sent) return [];
  const before = sent.snapshot;
  const now = snapshot(lead, contact);
  const changes: string[] = [];
  if (now.name && now.name !== before.name) changes.push(`case manager: ${contact.caseManagerName}`);
  if (now.email && now.email !== before.email) changes.push(`case manager email: ${contact.email}`);
  if (now.facilityEmail && now.facilityEmail !== before.facilityEmail) changes.push(`facility email: ${lead.email}`);
  if (now.phone && now.phone !== before.phone) changes.push(`phone: ${contact.directPhone || lead.phone}`);
  if (now.confirmed && !before.confirmed) changes.push('case manager confirmed');

  const sentIds = new Set(sent.peopleIds);
  const sentConfirmed = new Set(sent.confirmedIds ?? []);
  const newPeople = (contact.people ?? []).filter((p) => !sentIds.has(p.id));
  if (newPeople.length) {
    changes.push(`${newPeople.length} new case manager${newPeople.length === 1 ? '' : 's'}: ${newPeople.map((p) => p.name).join(', ')}`);
  }
  const newlyConfirmed = (contact.people ?? []).filter(
    (p) => p.confirmed && sentIds.has(p.id) && !sentConfirmed.has(p.id) && p.name.trim() !== now.name,
  );
  if (newlyConfirmed.length) {
    changes.push(`confirmed: ${newlyConfirmed.map((p) => p.name).join(', ')}`);
  }
  return changes;
}

export function sentState(lead: Lead, contact: Contact): SentState {
  if (!contact.sent) return 'new';
  return changesSinceSent(lead, contact).length ? 'updated' : 'sent';
}

/** Records that a contact went to the client in this batch. */
export function markSent(lead: Lead, contact: Contact, batch: string, now = new Date()): Contact {
  return {
    ...contact,
    sent: {
      at: now.toISOString(),
      batch,
      snapshot: snapshot(lead, contact),
      peopleIds: (contact.people ?? []).map((p) => p.id),
      confirmedIds: (contact.people ?? []).filter((p) => p.confirmed).map((p) => p.id),
    },
  };
}

/** Earlier exports, newest first, with how many contacts were last sent in each. */
export function sentBatches(contacts: Contact[]): Array<{ batch: string; at: string; count: number }> {
  const batches = new Map<string, { batch: string; at: string; count: number }>();
  for (const c of contacts) {
    if (!c.sent) continue;
    const entry = batches.get(c.sent.batch) ?? { batch: c.sent.batch, at: c.sent.at, count: 0 };
    entry.count += 1;
    if (c.sent.at < entry.at) entry.at = c.sent.at;
    batches.set(c.sent.batch, entry);
  }
  return [...batches.values()].sort((a, b) => b.at.localeCompare(a.at));
}
