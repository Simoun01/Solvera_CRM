import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

const USER_AGENT =
  'Mozilla/5.0 (compatible; SolveraLeadCallConsole/1.0; +contact-page lookup)';
const PAGE_TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 1_500_000;
const MAX_REDIRECTS = 4;
const MAX_EXTRA_PAGES = 5;
const SITE_DEADLINE_MS = 25_000;

// ---------------------------------------------------------------------------
// Safe fetching: public http(s) sites only. The address check runs when the
// connection is made, so a hostname cannot later point at a private network.
// ---------------------------------------------------------------------------

function isPublicAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    if (lower.startsWith('::ffff:')) return isPublicAddress(lower.slice(7));
    return !(
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb') ||
      lower.startsWith('ff')
    );
  }
  return false;
}

function publicOnlyLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const allowed = addresses.filter((a) => isPublicAddress(a.address));
    if (allowed.length === 0) {
      return callback(new Error(`Blocked non-public address for ${hostname}`));
    }
    if (options.all) return callback(null, allowed);
    return callback(null, allowed[0].address, allowed[0].family);
  });
}

export function normalizeWebsite(raw) {
  let value = String(raw || '').trim().split(/[;\s]/)[0];
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    if (url.port && !['80', '443'].includes(url.port)) return null;
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) return null;
    if (!url.hostname.includes('.') || url.hostname.endsWith('.local')) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function requestOnce(url) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(
      url,
      {
        method: 'GET',
        lookup: publicOnlyLookup,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'Accept-Encoding': 'gzip, deflate, br',
          'Accept-Language': 'en-US,en;q=0.8',
        },
        timeout: PAGE_TIMEOUT_MS,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          resolve({ redirect: res.headers.location });
          return;
        }
        const type = String(res.headers['content-type'] || '');
        if (status >= 400 || (type && !/html|text\/plain|xml/i.test(type))) {
          res.resume();
          resolve({ html: '' });
          return;
        }

        const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
        let stream = res;
        if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());

        const chunks = [];
        let size = 0;
        stream.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_PAGE_BYTES) {
            req.destroy();
            stream.destroy();
            resolve({ html: Buffer.concat(chunks).toString('utf8') });
            return;
          }
          chunks.push(chunk);
        });
        stream.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }));
        stream.on('error', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Timed out')));
    req.on('error', reject);
    req.end();
  });
}

/** Fetches a page, following redirects; every hop is checked again. */
async function fetchPage(startUrl) {
  let url = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const result = await requestOnce(url);
    if (result.redirect === undefined) return { url, html: result.html };
    const next = normalizeWebsite(new URL(result.redirect, url).toString());
    if (!next) return { url, html: '' };
    url = next;
  }
  return { url, html: '' };
}

// ---------------------------------------------------------------------------
// Finding and ranking emails
// ---------------------------------------------------------------------------

const EMAIL_PATTERN = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}/gi;
const FILE_SUFFIX = /\.(png|jpe?g|gif|svg|webp|avif|css|js|ico|woff2?|ttf|pdf|mp4)$/i;
const JUNK_DOMAINS =
  /(^|\.)(example\.(com|org|net)|domain\.com|email\.com|yourdomain\.com|sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|wix\.com|godaddy\.com|squarespace\.com|mailchimp\.com|w3\.org|schema\.org|cloudflare\.com|googlegroups\.com|jointcommission\.org|zoukisdefense\.com)$/i;
const JUNK_LOCAL = /^(noreply|no-reply|donotreply|do-not-reply|user|username|name|email|yourname|firstname\.lastname|test|webmaster|postmaster|abuse)$/i;

const GOOD_WORDS =
  /case|discharge|social|admission|admit|referral|intake|liaison|placement|transition|care-?coord|nursing|clinical|outreach|community|info|contact|hello|office|front|reception|general/i;
const POOR_WORDS =
  /career|job|recruit|hr|human|resume|employ|billing|account|payable|invoice|privacy|compliance|legal|media|press|pr|marketing|donat|foundation|volunteer|webmaster|it|security|vendor|purchas/i;

function decodeCloudflareEmail(hex) {
  try {
    const key = parseInt(hex.slice(0, 2), 16);
    let out = '';
    for (let i = 2; i < hex.length; i += 2) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    }
    return out;
  } catch {
    return '';
  }
}

function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&(amp|commat);/gi, (_m, n) => (n.toLowerCase() === 'amp' ? '&' : '@'))
    .replace(/%40/gi, '@')
    .replace(/\\u0040/gi, '@');
}

export function extractEmails(html) {
  const found = new Set();
  const add = (raw) => {
    const email = String(raw || '')
      .trim()
      .replace(/^mailto:/i, '')
      .split('?')[0]
      .replace(/^.*(%7c|\|)/i, '') // Outlook "safe link" prefixes
      .replace(/[.,;:)]+$/, '')
      .toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,24}$/.test(email)) return;
    const [local, domain] = email.split('@');
    if (FILE_SUFFIX.test(email) || /@\d+x\./.test(email)) return;
    if (JUNK_DOMAINS.test(domain) || JUNK_LOCAL.test(local)) return;
    if (/^[0-9a-f]{16,}$/.test(local)) return; // tracking ids
    found.add(email);
  };

  for (const m of html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) add(decodeCloudflareEmail(m[1]));
  for (const m of html.matchAll(/\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi)) {
    add(decodeCloudflareEmail(m[1]));
  }
  const decoded = decodeEntities(html);
  for (const m of decoded.matchAll(/mailto:([^"'<>\s]+)/gi)) add(decodeURIComponent(m[1]));
  // Text such as "intake [at] example [dot] org"
  const deobfuscated = decoded
    .replace(/\s*[[(]\s*at\s*[\])]\s*/gi, '@')
    .replace(/\s*[[(]\s*dot\s*[\])]\s*/gi, '.');
  for (const m of deobfuscated.matchAll(EMAIL_PATTERN)) add(m[0]);
  return [...found];
}

function siteDomain(hostname) {
  const parts = hostname.toLowerCase().replace(/^www\./, '').split('.');
  return parts.slice(-2).join('.');
}

/** Higher is better: same organisation, and an inbox meant for referrals. */
export function scoreEmail(email, siteDomains) {
  const [local, domain] = email.split('@');
  let score = 0;
  if (siteDomains.has(siteDomain(domain))) score += 50;
  if (GOOD_WORDS.test(local)) score += 20;
  if (/case|discharge|social|admission|referral|intake|liaison|placement/i.test(local)) score += 15;
  if (POOR_WORDS.test(local)) score -= 40;
  if (/gmail|yahoo|hotmail|outlook|aol|icloud/.test(domain)) score -= 5;
  return score;
}

function findContactPageLinks(html, baseUrl) {
  const links = [];
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    const href = m[1];
    const text = m[2].replace(/<[^>]+>/g, ' ');
    if (!/contact|about|location|refer|admission|social|case-?manage|discharge|transfer|care-?coord|patient-?services|staff|directory|connect|visit|leadership/i.test(`${href} ${text}`)) {
      continue;
    }
    try {
      const url = new URL(href, baseUrl);
      if (siteDomain(url.hostname) !== siteDomain(baseUrl.hostname)) continue;
      if (FILE_SUFFIX.test(url.pathname)) continue;
      url.hash = '';
      const priority = /refer|admission|case|social|discharge|transfer|contact/i.test(`${href} ${text}`) ? 0 : 1;
      links.push({ url: url.toString(), priority });
    } catch {
      // ignore malformed links
    }
  }
  return links.sort((a, b) => a.priority - b.priority).map((l) => l.url);
}

// ---------------------------------------------------------------------------
// Case management, social services and admissions contacts
// ---------------------------------------------------------------------------

const ROLE_PATTERN =
  /case manag|discharge plan|social (work|services)|medical social|admissions?\b|patient (placement|transfer)|transfer center|referral|liaison|utilization (review|management)|care coordinat|transitions? of care|director of nursing|\bDON\b|administrator/i;
const PHONE_PATTERN = /(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/;
const SKIP_LINE =
  /\b(learn|read more|about our|we offer|services include|click|apply|jobs?|careers?|employee|bonus|recruit|paralegal|attorney|law firm|donat|volunteer|privacy|billing|records)\b/i;
const CASE_MANAGEMENT = /case manag|discharge plan|social (work|services)|medical social|care coordinat|transitions? of care/i;

function htmlToLines(html) {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/td|\/th|\/tr|\/dt|\/dd|\/section|\/article|\/header|\/footer|\/address|\/span|\/a|\/strong|\/b)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' '),
  )
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 1 && line.length < 220);
}

function formatPhone(match) {
  return `(${match[1]}) ${match[2]}-${match[3]}`;
}

/**
 * Finds department lines such as "Case Management: (310) 900-8630" or
 * "Social Services - 714-992-3000". Staff names are not collected: hospital
 * sites rarely publish them, and guesses were wrong.
 */
export function extractRoleContacts(html, pageUrl) {
  const lines = htmlToLines(html);
  const out = [];
  lines.forEach((line, i) => {
    if (line.length > 140 || !ROLE_PATTERN.test(line) || SKIP_LINE.test(line)) return;
    // The number belongs to this label: same line first, then the next two
    const phoneLine = [line, lines[i + 1] || '', lines[i + 2] || ''].find((l) =>
      PHONE_PATTERN.test(l),
    );
    const phone = phoneLine ? phoneLine.match(PHONE_PATTERN) : null;
    const email = extractEmails([line, lines[i + 1] || ''].join('\n'))[0] || '';
    if (!phone && !email) return;
    const label = line
      .replace(PHONE_PATTERN, '')
      .replace(/[\s:\-–—|,]+$/, '')
      .replace(/^[\s:\-–—|,]+/, '')
      .slice(0, 80);
    out.push({
      role: label || line.slice(0, 80),
      phone: phone ? formatPhone(phone) : '',
      email,
      isCaseManagement: CASE_MANAGEMENT.test(line),
      source: pageUrl,
    });
  });
  return out;
}

/**
 * Looks for published emails on a facility's website: the page itself, then
 * its contact/admissions/about pages.
 * Returns emails best-first, each with the page it was found on.
 */
export async function findEmailsOnWebsite(rawWebsite) {
  const website = normalizeWebsite(rawWebsite);
  if (!website) {
    return { emails: [], contacts: [], pagesChecked: 0, error: 'Invalid website address.' };
  }

  const deadline = Date.now() + SITE_DEADLINE_MS;
  const results = new Map();
  const roleContacts = [];
  const siteDomains = new Set([siteDomain(website.hostname)]);
  const visited = new Set();
  let pagesChecked = 0;
  let firstError = '';

  const visit = async (url) => {
    if (visited.has(url) || Date.now() > deadline) return '';
    visited.add(url);
    try {
      const page = await fetchPage(normalizeWebsite(url) || website);
      pagesChecked += 1;
      if (page.html) siteDomains.add(siteDomain(page.url.hostname)); // followed redirects
      for (const email of extractEmails(page.html)) {
        if (!results.has(email)) results.set(email, page.url.toString());
      }
      roleContacts.push(...extractRoleContacts(page.html, page.url.toString()));
      return page.html;
    } catch (err) {
      if (!firstError) firstError = err instanceof Error ? err.message : 'Fetch failed';
      return '';
    }
  };

  const homeHtml = await visit(website.toString());
  const root = new URL('/', website);
  const candidates = [
    ...findContactPageLinks(homeHtml, website),
    ...(website.pathname !== '/' ? [root.toString()] : []),
    new URL('/contact', root).toString(),
    new URL('/contact-us', root).toString(),
  ];
  const extra = [...new Set(candidates)].filter((u) => !visited.has(u)).slice(0, MAX_EXTRA_PAGES);
  // Two pages at a time, to stay polite to small sites
  for (let i = 0; i < extra.length && Date.now() < deadline; i += 2) {
    await Promise.all(extra.slice(i, i + 2).map(visit));
  }

  const emails = [...results.entries()]
    .map(([email, source]) => ({ email, source, score: scoreEmail(email, siteDomains) }))
    .filter((e) => e.score > -40)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);

  const seen = new Set();
  const contacts = roleContacts
    .filter((c) => !c.email || siteDomains.has(siteDomain(c.email.split('@')[1])))
    .filter((c) => {
      const key = c.phone || c.email;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => Number(b.isCaseManagement) - Number(a.isCaseManagement))
    .slice(0, 6);

  return {
    emails,
    contacts,
    pagesChecked,
    error: pagesChecked === 0 ? firstError || 'Could not open the website.' : undefined,
  };
}
