import { requireAuth } from './auth.js';

// The NPI Registry (NPPES) is the public federal list of US healthcare
// providers. Social workers and case managers who bill or refer under their
// own NPI list their practice address, so we can match them to a facility.
// https://npiregistry.cms.hhs.gov/api-page
const NPPES_URL = 'https://npiregistry.cms.hhs.gov/api/';
const TAXONOMIES = ['Case Manager/Care Coordinator', 'Case Management', 'Social Worker'];
const PAGE_SIZE = 200;
const MAX_PAGES = 3;
const MAX_PEOPLE = 15;

const DIRECTIONS = new Set(['N', 'S', 'E', 'W', 'NORTH', 'SOUTH', 'EAST', 'WEST', 'NE', 'NW', 'SE', 'SW']);

/** "3700 E. South St, Suite 2" → "3700 SOUTH": house number + street name. */
export function streetKey(street) {
  const tokens = String(street || '')
    .toUpperCase()
    .replace(/[.,#]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length < 2 || !/^\d+[A-Z]?$/.test(tokens[0])) return '';
  const rest = tokens.slice(1);
  if (rest.length > 1 && DIRECTIONS.has(rest[0])) rest.shift();
  return `${tokens[0]} ${rest[0]}`;
}

/** Pulls street, ZIP and city out of "9333 E Imperial Hwy, Downey, CA 90242". */
export function parseAddress(address) {
  const text = String(address || '').trim();
  const zip = (text.match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/) || [])[1] || '';
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  const street = parts[0] || '';
  const cityPart = parts.length > 1 ? parts[1].replace(/\b\d{5}(?:-\d{4})?\b/, '').trim() : '';
  const city = /^(CA|California)$/i.test(cityPart) ? '' : cityPart.replace(/\s+(CA|California)$/i, '');
  return { street, zip, city };
}

function titleCase(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_m, sep, ch) => sep + ch.toUpperCase())
    .replace(/\bMc(\p{L})/gu, (_m, ch) => `Mc${ch.toUpperCase()}`);
}

function formatPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : '';
}

async function searchPage(taxonomy, place, skip) {
  const params = new URLSearchParams({
    version: '2.1',
    enumeration_type: 'NPI-1',
    taxonomy_description: taxonomy,
    state: 'CA',
    limit: String(PAGE_SIZE),
    skip: String(skip),
    ...(place.zip ? { postal_code: place.zip } : { city: place.city }),
  });
  const res = await fetch(`${NPPES_URL}?${params}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`NPI Registry HTTP ${res.status}`);
  const data = await res.json();
  // An unknown taxonomy comes back as an error message, not results
  return Array.isArray(data.results) ? data.results : [];
}

/**
 * People registered (as social worker or case manager) at the facility's
 * street address, most recently updated first.
 */
export async function findPeopleAtAddress(address) {
  const place = parseAddress(address);
  const key = streetKey(place.street);
  if (!key || (!place.zip && !place.city)) {
    return {
      people: [],
      error: 'Needs a street address with a ZIP code or city, e.g. "9333 Imperial Hwy, Downey, CA 90242".',
    };
  }

  const people = new Map();
  let failures = 0;
  await Promise.all(
    TAXONOMIES.map(async (taxonomy) => {
      for (let page = 0; page < MAX_PAGES; page += 1) {
        let results;
        try {
          results = await searchPage(taxonomy, place, page * PAGE_SIZE);
        } catch {
          failures += 1;
          return;
        }
        for (const r of results) {
          const location = (r.addresses || []).find((a) => a.address_purpose === 'LOCATION');
          if (!location || streetKey(location.address_1) !== key) continue;
          const basic = r.basic || {};
          const taxonomyEntry =
            (r.taxonomies || []).find((t) => /social work|case manag/i.test(t.desc || '')) ||
            (r.taxonomies || []).find((t) => t.primary) ||
            {};
          people.set(String(r.number), {
            npi: String(r.number),
            name: titleCase(`${basic.first_name || ''} ${basic.last_name || ''}`.trim()),
            credential: String(basic.credential || '').replace(/\./g, '').trim(),
            role: taxonomyEntry.desc || taxonomy,
            phone: formatPhone(location.telephone_number),
            lastUpdated: basic.last_updated || '',
            source: `https://npiregistry.cms.hhs.gov/provider-view/${r.number}`,
          });
        }
        if (results.length < PAGE_SIZE) return;
      }
    }),
  );

  const sorted = [...people.values()]
    .filter((p) => p.name)
    .sort((a, b) => {
      // Case managers first, then most recently updated
      const cm = Number(/case manag/i.test(b.role)) - Number(/case manag/i.test(a.role));
      return cm || b.lastUpdated.localeCompare(a.lastUpdated);
    })
    .slice(0, MAX_PEOPLE);

  return {
    people: sorted,
    error: failures === TAXONOMIES.length ? 'The NPI Registry did not respond. Try again later.' : undefined,
  };
}

/** POST { address } → registered social workers and case managers there. */
export const peopleLookupHandler = requireAuth('POST', async (req, res) => {
  const address = typeof req.body?.address === 'string' ? req.body.address.trim() : '';
  if (!address || address.length > 300) {
    res.status(400).json({ error: 'A facility address is required.' });
    return;
  }
  try {
    res.json(await findPeopleAtAddress(address));
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'NPI Registry lookup failed.',
    });
  }
});
