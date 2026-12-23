import { requireAuth } from './auth.js';

const SOLVERA_USER_AGENT =
  'SolveraLeadCallConsole/1.0 (Solvera Recuperative Care, 9275 Van Ruiten St, Bellflower CA)';

// Fair-use OSM throttling & in-memory cache (per server instance)
let lastNominatimRequestAt = 0;
let lastOverpassRequestAt = 0;
let cachedGeocode = null;

const overpassMemoryCache = new Map();
const OVERPASS_MEM_TTL_MS = 15 * 60 * 1000;

// Geocode Solvera's address via Nominatim with descriptive User-Agent & fair-use caching
export const geocodeHandler = requireAuth('GET', async (req, res) => {
  const query =
    typeof req.query.q === 'string' && req.query.q.trim()
      ? req.query.q.trim()
      : '9275 Van Ruiten St, Bellflower, CA 90706';

  if (cachedGeocode) {
    res.json(cachedGeocode);
    return;
  }

  const now = Date.now();
  const waitMs = Math.max(0, 1200 - (now - lastNominatimRequestAt));
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  lastNominatimRequestAt = Date.now();

  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
      query,
    )}`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': SOLVERA_USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      res.json({
        lat: 33.888,
        lng: -118.127,
        displayName: query,
        verifiedByNominatim: false,
      });
      return;
    }

    const results = await response.json();

    if (Array.isArray(results) && results.length > 0) {
      const lat = Number(results[0].lat);
      const lng = Number(results[0].lon);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        cachedGeocode = {
          lat,
          lng,
          displayName: results[0].display_name || query,
          verifiedByNominatim: true,
        };
        res.json(cachedGeocode);
        return;
      }
    }

    res.json({
      lat: 33.888,
      lng: -118.127,
      displayName: query,
      verifiedByNominatim: false,
    });
  } catch {
    res.json({
      lat: 33.888,
      lng: -118.127,
      displayName: query,
      verifiedByNominatim: false,
    });
  }
});

// Query OpenStreetMap Overpass API with fair-use throttling & caching
export const overpassHandler = requireAuth('POST', async (req, res) => {
  const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
  if (!query) {
    res.status(400).json({ error: 'Missing Overpass query.' });
    return;
  }

  const memEntry = overpassMemoryCache.get(query);
  if (memEntry && Date.now() - memEntry.timestamp < OVERPASS_MEM_TTL_MS) {
    res.json(memEntry.data);
    return;
  }

  const now = Date.now();
  const waitMs = Math.max(0, 1200 - (now - lastOverpassRequestAt));
  if (waitMs > 0) {
    await new Promise((r) => setTimeout(r, waitMs));
  }
  lastOverpassRequestAt = Date.now();

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  let lastError = 'Overpass request failed.';
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Accept: 'application/json',
          'User-Agent': SOLVERA_USER_AGENT,
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(10000),
      });

      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.includes('json')) {
        lastError = `Overpass HTTP ${response.status}`;
        continue;
      }

      const data = await response.json();
      overpassMemoryCache.set(query, { timestamp: Date.now(), data });
      res.json(data);
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Overpass timeout';
    }
  }

  res.json({
    elements: [],
    upstreamUnavailable: true,
    error: lastError,
  });
});
