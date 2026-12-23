import test from 'node:test';
import assert from 'node:assert/strict';
import { getSeededLeads, SEEDED_CALLS, SEEDED_CONTACTS } from '../data/seedData';
import { buildSearchDocument, groupCallsByLead, matchesSearch } from './search';
import { buildGhlCsv, GHL_HEADERS, splitAddress, splitName, toE164 } from './ghlExport';

const callsByLead = groupCallsByLead(SEEDED_CALLS);
const rows = SEEDED_CONTACTS.map((contact) => ({
  contact,
  lead: getSeededLeads().find((l) => l.id === contact.leadId)!,
  calls: callsByLead.get(contact.leadId) ?? [],
}));
const find = (q: string) =>
  rows
    .filter((r) => matchesSearch(buildSearchDocument(r.lead, r.contact, r.calls), q))
    .map((r) => r.lead.id);

test('search covers case manager, email, phone, status and call content', () => {
  assert.deepEqual(find('marcus'), ['seed-kaiser-downey']);
  assert.deepEqual(find('chen downey'), ['seed-kaiser-downey']);
  assert.deepEqual(find('PALVAREZ@'), ['seed-lakewood-regional']);
  assert.deepEqual(find('5625550145'), ['seed-bellflower-behavioral']);
  assert.deepEqual(find('+1 562-555-0145'), ['seed-bellflower-behavioral']);
  assert.deepEqual(find('referral source'), ['seed-bellflower-behavioral']);
  assert.deepEqual(find('walker assistance'), ['seed-kaiser-downey']);
  assert.deepEqual(find('nobody-here'), []);
  assert.equal(find('  ').length, rows.length);
});

test('phone, name and address are split into GHL formats', () => {
  assert.equal(toE164('(562) 555-0145'), '+15625550145');
  assert.equal(toE164('+1-562-555-0145;+1-562-555-0146'), '+15625550145');
  assert.equal(toE164('562-555-0145 ext. 22'), '+15625550145');
  assert.equal(toE164('+63 917 123 4567'), '+639171234567');
  assert.equal(toE164('555-0145'), '');
  assert.deepEqual(splitName('Marcus Chen, RN, CCM'), {
    firstName: 'Marcus', lastName: 'Chen', credentials: 'RN, CCM',
  });
  assert.deepEqual(splitAddress('10025 Alondra Blvd, Bellflower, CA 90706'), {
    street: '10025 Alondra Blvd', city: 'Bellflower', state: 'CA', postalCode: '90706',
  });
  assert.deepEqual(splitAddress('10025 Alondra Blvd, 90706'), {
    street: '10025 Alondra Blvd', city: '', state: '', postalCode: '90706',
  });
  assert.equal(splitAddress('100 Main St NE').street, '100 Main St NE');
});

test('CSV quotes values, blocks formulas and skips contacts GHL would reject', () => {
  const base = rows[0];
  const make = (lead: object, contact: object) => ({
    calls: [], lead: { ...base.lead, ...lead }, contact: { ...base.contact, ...contact },
  });
  const result = buildGhlCsv([
    make({ name: '=HYPERLINK("x")' }, { notes: 'Said "hi",\nthen left', directPhone: '562-555-0145 x22' }),
    make({ phone: '' }, { caseManagerName: '', email: '', directPhone: '' }),
  ]);
  assert.equal(result.exportedCount, 1);
  assert.equal(result.skippedCount, 1);
  assert.ok(result.csv.startsWith(GHL_HEADERS.join(',') + '\r\n'));
  assert.ok(result.csv.includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(result.csv.includes('"Said ""hi"",\nthen left\n\nDirect phone as entered: 562-555-0145 x22"'));
  assert.ok(result.csv.includes(',+15625550145,'));
});
