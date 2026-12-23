import type { Contact, Lead, PersonSource, SavedPerson } from '../types';

/** Positions worth saving from Hunter.io domain results. */
export const RELEVANT_POSITION =
  /case manag|social work|social serv|discharge|admission|referral|intake|liaison|placement|care coordinat|transition|utilization/i;

export const PERSON_SOURCES: PersonSource[] = [
  'LinkedIn',
  'Phone call',
  'Facility website',
  'NPI Registry',
  'Hunter.io',
  'Other',
];

/** The note added to titles that still need a call to confirm. */
export const UNCONFIRMED_SUFFIX = ' (NPI Registry — confirm on call)';

export function newPersonId(): string {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Name without credentials, lower-cased, for matching the same person. */
export function personKey(name: string): string {
  return name.split(',')[0].toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
}

function samePerson(a: SavedPerson, b: Pick<SavedPerson, 'name' | 'npi'>): boolean {
  if (a.npi && b.npi) return a.npi === b.npi;
  return personKey(a.name) === personKey(b.name);
}

/**
 * Adds people to a contact's saved list. Someone already saved keeps their
 * confirmation and anything typed by hand; only empty fields are filled in.
 */
export function savePeople(
  contact: Contact,
  found: Array<Omit<SavedPerson, 'id' | 'confirmed' | 'addedAt'>>,
  now = new Date(),
): Contact {
  const people = [...(contact.people ?? [])];
  for (const person of found) {
    if (!person.name.trim()) continue;
    const i = people.findIndex((p) => samePerson(p, person));
    if (i === -1) {
      people.push({ ...person, id: newPersonId(), confirmed: false, addedAt: now.toISOString() });
    } else {
      const old = people[i];
      people[i] = {
        ...old,
        title: old.title || person.title,
        email: old.email || person.email,
        phone: old.phone || person.phone,
        profileUrl: old.profileUrl || person.profileUrl,
        npi: old.npi || person.npi,
        lastUpdated: person.lastUpdated || old.lastUpdated,
      };
    }
  }
  return { ...contact, people };
}

export function isMainPerson(contact: Contact, person: SavedPerson): boolean {
  return Boolean(contact.caseManagerName.trim()) && personKey(contact.caseManagerName) === personKey(person.name);
}

/** The saved entry for the contact's main case manager, if there is one. */
export function mainPerson(contact: Contact): SavedPerson | undefined {
  return (contact.people ?? []).find((p) => isMainPerson(contact, p));
}

/** Is the main case manager confirmed? */
export function isMainConfirmed(contact: Contact): boolean {
  return Boolean(contact.caseManagerName.trim()) && Boolean(mainPerson(contact)?.confirmed);
}

function cleanTitle(title: string): string {
  return title.replace(UNCONFIRMED_SUFFIX, '').trim();
}

/** Makes a saved person the main case manager shown and exported for the facility. */
export function setMainPerson(contact: Contact, personId: string, now = new Date()): Contact {
  const person = contact.people?.find((p) => p.id === personId);
  if (!person) return contact;
  const title = person.title || 'Case Manager / Discharge Planner';
  return {
    ...contact,
    caseManagerName: person.name,
    title: person.confirmed || person.source !== 'NPI Registry' ? cleanTitle(title) : `${cleanTitle(title)}${UNCONFIRMED_SUFFIX}`,
    email: person.email || '',
    directPhone: person.phone || contact.directPhone,
    updatedAt: now.toISOString(),
  };
}

export function updatePerson(
  contact: Contact,
  personId: string,
  changes: Partial<SavedPerson>,
  now = new Date(),
): Contact {
  const before = contact.people?.find((p) => p.id === personId);
  if (!before) return contact;
  const after: SavedPerson = { ...before, ...changes };
  if (changes.confirmed !== undefined) {
    after.confirmedAt = changes.confirmed ? now.toISOString() : undefined;
  }
  const next: Contact = {
    ...contact,
    people: contact.people!.map((p) => (p.id === personId ? after : p)),
    updatedAt: now.toISOString(),
  };
  // Keep the main case manager fields in step with their saved entry
  if (isMainPerson(contact, before)) {
    next.caseManagerName = after.name;
    if (changes.email !== undefined) next.email = after.email;
    if (changes.phone !== undefined && after.phone) next.directPhone = after.phone;
    if (changes.title !== undefined) next.title = after.title;
    if (changes.confirmed === true) next.title = cleanTitle(next.title);
  }
  return next;
}

export function removePerson(contact: Contact, personId: string, now = new Date()): Contact {
  const person = contact.people?.find((p) => p.id === personId);
  const next: Contact = {
    ...contact,
    people: (contact.people ?? []).filter((p) => p.id !== personId),
    updatedAt: now.toISOString(),
  };
  // Removing the main case manager clears the fields copied from them
  if (person && isMainPerson(contact, person)) {
    next.caseManagerName = '';
    next.title = 'Case Manager / Discharge Planner';
    if (person.email && contact.email === person.email) next.email = '';
  }
  return next;
}

/** Saved people other than the main case manager. */
export function otherPeople(contact: Contact): SavedPerson[] {
  return (contact.people ?? []).filter((p) => !isMainPerson(contact, p));
}

/** A shortened facility name that search engines match better. */
function searchName(lead: Lead): string {
  return lead.name.replace(/\s*[-–—(].*$/, '').trim() || lead.name;
}

/** Links that open a search in the user's own browser (nothing is scraped). */
export function facilitySearchLinks(lead: Lead): { label: string; url: string }[] {
  const name = searchName(lead);
  const city = lead.address.split(',').map((s) => s.trim()).filter(Boolean).slice(-2, -1)[0] ?? '';
  const q = encodeURIComponent;
  return [
    {
      label: 'Search LinkedIn',
      url: `https://www.linkedin.com/search/results/people/?keywords=${q(`case manager ${name}`)}`,
    },
    {
      label: 'Search Google (LinkedIn profiles)',
      url: `https://www.google.com/search?q=${q(`site:linkedin.com/in ("case manager" OR "social worker" OR "discharge planner") "${name}"`)}`,
    },
    {
      label: 'Search Google (staff & emails)',
      url: `https://www.google.com/search?q=${q(`"${name}" ${city} ("case management" OR "discharge planning" OR "social services") email`)}`,
    },
  ];
}

export function personSearchLinks(person: SavedPerson, lead: Lead): { label: string; url: string }[] {
  const name = person.name.split(',')[0].trim();
  const q = encodeURIComponent;
  const links = [
    {
      label: 'LinkedIn',
      url: person.profileUrl || `https://www.linkedin.com/search/results/people/?keywords=${q(`${name} ${searchName(lead)}`)}`,
    },
    { label: 'Google', url: `https://www.google.com/search?q=${q(`"${name}" "${searchName(lead)}"`)}` },
    { label: 'CA license', url: 'https://search.dca.ca.gov/' },
  ];
  if (person.npi) {
    links.push({ label: 'NPI record', url: `https://npiregistry.cms.hhs.gov/provider-view/${person.npi}` });
  }
  return links;
}

/** A one-line summary of a saved person for notes and exports. */
export function describePerson(person: SavedPerson): string {
  return [
    person.name,
    cleanTitle(person.title),
    person.email,
    person.phone,
    `${person.source}${person.confirmed ? ', confirmed' : ', not confirmed'}`,
  ]
    .filter(Boolean)
    .join(' · ');
}
