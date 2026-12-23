import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'solvera_session';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const FAILED_LOGIN_DELAY_MS = 1000;

let cachedKey = { password: '', key: null };

function getPassword() {
  return process.env.APP_PASSWORD || '';
}

/** Always required on Vercel; elsewhere only when APP_PASSWORD is set. */
function isPasswordRequired() {
  return Boolean(process.env.VERCEL || getPassword());
}

// Slow key derivation makes the password hard to guess from a leaked cookie.
function getKey() {
  const password = getPassword();
  if (!cachedKey.key || cachedKey.password !== password) {
    cachedKey = { password, key: scryptSync(password, 'solvera-session-v1', 32) };
  }
  return cachedKey.key;
}

function sign(value) {
  return createHmac('sha256', getKey()).update(value).digest('hex');
}

function safeEqual(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function isAuthenticated(req) {
  if (!isPasswordRequired()) return true;
  if (!getPassword()) return false;

  const cookie = (req.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (!cookie) return false;

  const [expires, signature] = cookie.slice(COOKIE_NAME.length + 1).split('.');
  if (!expires || !signature || !safeEqual(signature, sign(expires))) return false;
  return Number(expires) > Date.now();
}

/** Wraps an API handler so it only runs for signed-in users. */
export function requireAuth(method, handler) {
  return async (req, res) => {
    if (req.method !== method) {
      res.setHeader('Allow', method);
      res.status(405).json({ error: 'Method not allowed.' });
      return;
    }
    if (!isAuthenticated(req)) {
      res.status(401).json({ error: 'Please sign in, then try again.' });
      return;
    }
    await handler(req, res);
  };
}

/** GET reports the sign-in state; POST { password } signs in. */
export async function sessionHandler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'GET') {
    res.json({
      authenticated: isAuthenticated(req),
      configured: !isPasswordRequired() || Boolean(getPassword()),
    });
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  if (!isPasswordRequired()) {
    res.json({ authenticated: true });
    return;
  }
  if (!getPassword()) {
    res.status(503).json({ error: 'APP_PASSWORD is not configured on the server.' });
    return;
  }

  const attempt = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!safeEqual(sign(`login:${attempt}`), sign(`login:${getPassword()}`))) {
    await new Promise((r) => setTimeout(r, FAILED_LOGIN_DELAY_MS));
    res.status(401).json({ error: 'Incorrect password.' });
    return;
  }

  const expires = String(Date.now() + SESSION_SECONDS * 1000);
  const isHttps =
    Boolean(process.env.VERCEL) || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${expires}.${sign(expires)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Strict${
      isHttps ? '; Secure' : ''
    }`,
  );
  res.json({ authenticated: true });
}
