import { requireAuth } from './auth.js';

// Optional: Hunter.io finds email addresses published around the web for a
// domain, and guesses-then-verifies a named person's address. It needs the
// account owner's HUNTER_API_KEY; every search uses one of their credits.
// https://hunter.io/api-documentation/v2
const HUNTER_URL = 'https://api.hunter.io/v2';
const RELEVANT_POSITION =
  /case manag|social work|social serv|discharge|admission|referral|intake|liaison|placement|care coordinat|transition|utilization|nursing|administrator/i;

function apiKey() {
  return process.env.HUNTER_API_KEY || '';
}

export function isHunterConfigured() {
  return Boolean(apiKey());
}

async function hunterGet(path, params) {
  const url = `${HUNTER_URL}/${path}?${new URLSearchParams({ ...params, api_key: apiKey() })}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = body?.errors?.[0]?.details || body?.errors?.[0]?.id || `HTTP ${res.status}`;
    const message =
      res.status === 401
        ? 'The Hunter API key is not valid. Check HUNTER_API_KEY in your environment variables.'
        : res.status === 429 || /limit|quota|credits?/i.test(detail)
          ? `Hunter limit reached: ${detail}`
          : `Hunter: ${detail}`;
    const error = new Error(message);
    error.status = res.status === 401 ? 502 : res.status;
    throw error;
  }
  return body;
}

export function domainFromWebsite(website) {
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    const labels = url.hostname.toLowerCase().replace(/^www\./, '').split('.');
    // Search the organisation's main domain, not a sub-site such as
    // thrive.kaiserpermanente.org. Government sites keep three parts (dsh.ca.gov).
    const keep = /^(gov|us)$/.test(labels[labels.length - 1]) ? 3 : 2;
    return labels.slice(-keep).join('.');
  } catch {
    return '';
  }
}

/** "Breanna Rodriguez, LCSW" → { first: 'Breanna', last: 'Rodriguez' } */
export function splitPersonName(raw) {
  const name = String(raw || '').split(',')[0].replace(/\b(Dr|Mr|Mrs|Ms)\.?\s+/gi, '').trim();
  const words = name.split(/\s+/).filter((w) => !/^[A-Z]{2,5}$/.test(w)); // drop trailing "LCSW"
  return words.length >= 2 ? { first: words[0], last: words[words.length - 1] } : null;
}

function toEmail(e) {
  return {
    email: String(e.value || '').toLowerCase(),
    name: [e.first_name, e.last_name].filter(Boolean).join(' '),
    position: e.position || '',
    type: e.type || '',
    confidence: Number(e.confidence) || 0,
    status: e.verification?.status || '',
    source: e.sources?.[0]?.uri || '',
  };
}

/** Emails Hunter knows at the facility's domain, most useful first. */
export async function searchDomain(website) {
  const domain = domainFromWebsite(website);
  if (!domain) throw Object.assign(new Error('A website is needed to search its domain.'), { status: 400 });
  // limit 10 keeps it to one credit and within the free plan's page size
  const body = await hunterGet('domain-search', { domain, limit: '10' });
  const emails = (body.data?.emails || [])
    .map(toEmail)
    .filter((e) => e.email && e.status !== 'invalid')
    .sort((a, b) => {
      const rank = (e) =>
        (RELEVANT_POSITION.test(e.position) ? 2 : 0) + (e.type === 'generic' ? 1 : 0);
      return rank(b) - rank(a) || b.confidence - a.confidence;
    });
  return { kind: 'domain', domain, emails, organization: body.data?.organization || '' };
}

/** A named person's most likely address at the facility's domain. */
export async function findPerson(website, fullName) {
  const domain = domainFromWebsite(website);
  const person = splitPersonName(fullName);
  if (!domain || !person) {
    throw Object.assign(new Error('Needs a website and a first and last name.'), { status: 400 });
  }
  try {
    const body = await hunterGet('email-finder', {
      domain,
      first_name: person.first,
      last_name: person.last,
    });
    const d = body.data || {};
    const found = d.email
      ? [
          {
            email: String(d.email).toLowerCase(),
            name: [d.first_name, d.last_name].filter(Boolean).join(' ') || fullName,
            position: d.position || '',
            type: 'personal',
            confidence: Number(d.score) || 0,
            status: d.verification?.status || '',
            source: d.sources?.[0]?.uri || '',
          },
        ].filter((e) => e.status !== 'invalid')
      : [];
    return { kind: 'person', domain, person: fullName, emails: found };
  } catch (err) {
    // "No email found" is a normal answer, not a failure
    if (err.status === 404) return { kind: 'person', domain, person: fullName, emails: [] };
    throw err;
  }
}

async function creditsLeft() {
  try {
    const body = await hunterGet('account', {});
    const searches = body.data?.requests?.searches;
    if (searches && typeof searches.available === 'number') {
      return Math.max(0, searches.available - (searches.used || 0));
    }
    const credits = body.data?.requests?.credits;
    if (credits && typeof credits.available === 'number') {
      return Math.max(0, credits.available - (credits.used || 0));
    }
  } catch {
    // Account details are a nice-to-have
  }
  return null;
}

/**
 * GET → { configured, creditsLeft }
 * POST { action: 'domain', website } or { action: 'person', website, name }
 */
export const hunterHandler = async (req, res) => {
  const method = req.method === 'GET' ? 'GET' : 'POST';
  return requireAuth(method, async (request, response) => {
    if (!isHunterConfigured()) {
      if (request.method === 'GET') {
        response.json({ configured: false, creditsLeft: null });
        return;
      }
      response.status(503).json({ error: 'Hunter.io is not set up. Add HUNTER_API_KEY to use it.' });
      return;
    }
    if (request.method === 'GET') {
      response.json({ configured: true, creditsLeft: await creditsLeft() });
      return;
    }
    const { action, website, name } = request.body || {};
    try {
      if (action === 'person') response.json(await findPerson(String(website || ''), String(name || '')));
      else if (action === 'domain') response.json(await searchDomain(String(website || '')));
      else response.status(400).json({ error: 'Unknown action.' });
    } catch (err) {
      response.status(err.status && err.status < 600 ? err.status : 502).json({
        error: err instanceof Error ? err.message : 'Hunter lookup failed.',
      });
    }
  })(req, res);
};
