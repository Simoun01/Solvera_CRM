import type { CallRecord, Contact, Lead } from '../types';

export interface SearchDocument {
  text: string;
  phones: string[];
}

export function groupCallsByLead(calls: CallRecord[]): Map<string, CallRecord[]> {
  const grouped = new Map<string, CallRecord[]>();
  for (const call of calls) {
    const existing = grouped.get(call.contactId);
    if (existing) existing.push(call);
    else grouped.set(call.contactId, [call]);
  }
  return grouped;
}

/** Everything searchable about a facility, its linked case manager, and its calls. */
export function buildSearchDocument(
  lead: Lead | undefined,
  contact: Contact | undefined,
  calls: CallRecord[] = [],
): SearchDocument {
  const parts: Array<string | undefined> = [
    lead?.name,
    lead?.category,
    lead?.address,
    lead?.phone,
    lead?.email,
    lead?.website,
    contact?.caseManagerName,
    contact?.title,
    contact?.directPhone,
    contact?.email,
    contact?.status,
    contact?.notes,
  ];
  for (const person of contact?.people ?? []) {
    parts.push(person.name, person.title, person.email, person.phone, person.source);
  }
  for (const call of calls) {
    parts.push(call.facilityName, call.transcript, call.nextAction, call.followUpDate);
    if (call.summary) {
      parts.push(
        call.summary.caseManagerName,
        call.summary.caseManagerTitle,
        call.summary.threeSentenceSummary,
        call.summary.referralReason,
        call.summary.nextAction,
        call.summary.followUpDate,
        ...call.summary.keyPoints,
      );
    }
  }
  return {
    text: parts.filter(Boolean).join('\n').toLowerCase(),
    phones: [lead?.phone, contact?.directPhone]
      .map((p) => (p ?? '').replace(/\D/g, ''))
      .filter(Boolean),
  };
}

const isWordChar = (ch: string | undefined) => Boolean(ch && /[\p{L}\p{N}]/u.test(ch));

/** True when `word` appears at the start of a word, so "ana" skips "Manager". */
function containsWordPrefix(text: string, word: string): boolean {
  // A query starting mid-word, like "@harbor" or ".org", matches anywhere
  if (!isWordChar(word[0])) return text.includes(word);
  for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) {
    if (!isWordChar(text[i - 1])) return true;
  }
  return false;
}

/**
 * Every word must start a word somewhere in the record, in any order.
 * Phone numbers match in any format.
 */
export function matchesSearch(doc: SearchDocument, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (q.split(/\s+/).every((word) => containsWordPrefix(doc.text, word))) return true;

  if (!/^[\d\s().+-]+$/.test(q)) return false;
  const digits = q.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return digits.length >= 3 && doc.phones.some((p) => p.includes(digits));
}
