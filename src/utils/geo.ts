import type { Coordinates, FacilityCategory, Lead } from '../types';

export const SOLVERA_ADDRESS = '9275 Van Ruiten St, Bellflower, CA 90706';

export const SOLVERA_FALLBACK_COORDS: Coordinates = {
  lat: 33.888,
  lng: -118.127,
};

export const MILES_TO_METERS = 1609.344;

export const ALL_FACILITY_CATEGORIES: FacilityCategory[] = [
  'SNF',
  'Hospital',
  'Rehabilitation center',
  'Jail / correctional facility',
];

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string | undefined>;
}

export interface OverpassResponse {
  elements?: OverpassElement[];
}

export function milesToMeters(miles: number): number {
  return Math.round(miles * MILES_TO_METERS);
}

export function haversineDistanceMiles(a: Coordinates, b: Coordinates): number {
  const earthRadiusMiles = 3958.7613;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return Math.round(earthRadiusMiles * c * 100) / 100;
}

export function buildOverpassQuery(
  center: Coordinates,
  radiusMiles: number,
  categories: FacilityCategory[],
): string {
  if (categories.length === 0) return '';
  const radiusMeters = milesToMeters(radiusMiles);
  const around = `around:${radiusMeters},${center.lat.toFixed(6)},${center.lng.toFixed(6)}`;
  const clauses: string[] = [];

  for (const category of categories) {
    if (category === 'SNF') {
      clauses.push(`  nwr["amenity"="nursing_home"](${around});`);
      clauses.push(`  nwr["healthcare"="nursing"](${around});`);
    } else if (category === 'Hospital') {
      clauses.push(`  nwr["amenity"="hospital"](${around});`);
    } else if (category === 'Rehabilitation center') {
      clauses.push(`  nwr["healthcare"="rehabilitation"](${around});`);
      clauses.push(
        `  nwr["amenity"="clinic"]["name"~"Rehab|Rehabilitation|Recovery|Post-Acute|Subacute",i](${around});`,
      );
    } else if (category === 'Jail / correctional facility') {
      clauses.push(`  nwr["amenity"="prison"](${around});`);
    }
  }

  return `[out:json][timeout:25];\n(\n${clauses.join('\n')}\n);\nout center;`;
}

export function classifyOsmElement(
  tags: Record<string, string | undefined> | undefined,
): FacilityCategory | null {
  if (!tags) return null;
  const amenity = (tags.amenity || '').toLowerCase();
  const healthcare = (tags.healthcare || '').toLowerCase();
  const name = (tags.name || '').toLowerCase();

  if (amenity === 'nursing_home' || healthcare === 'nursing') {
    return 'SNF';
  }
  if (amenity === 'hospital') {
    return 'Hospital';
  }
  if (
    healthcare === 'rehabilitation' ||
    (amenity === 'clinic' &&
      /rehab|rehabilitation|recovery|post-acute|subacute/.test(name))
  ) {
    return 'Rehabilitation center';
  }
  if (amenity === 'prison') {
    return 'Jail / correctional facility';
  }
  return null;
}

export function formatOsmAddress(
  tags: Record<string, string | undefined> | undefined,
): string {
  if (!tags) return '';
  if (tags['addr:full']?.trim()) {
    return tags['addr:full'].trim();
  }
  const houseNumber = tags['addr:housenumber']?.trim() || '';
  const street = tags['addr:street']?.trim() || '';
  const city = tags['addr:city']?.trim() || '';
  const state = tags['addr:state']?.trim() || '';
  const postcode = tags['addr:postcode']?.trim() || '';

  const line1 = [houseNumber, street].filter(Boolean).join(' ');
  const cityState = [city, state].filter(Boolean).join(', ');
  const line2 = [cityState, postcode].filter(Boolean).join(' ');
  return [line1, line2].filter(Boolean).join(', ');
}

export function extractOsmPhone(
  tags: Record<string, string | undefined> | undefined,
): string {
  if (!tags) return '';
  return (
    tags.phone?.trim() ||
    tags['contact:phone']?.trim() ||
    tags.telephone?.trim() ||
    tags['contact:mobile']?.trim() ||
    ''
  );
}

export function extractOsmEmail(
  tags: Record<string, string | undefined> | undefined,
): string {
  const raw = tags?.email?.trim() || tags?.['contact:email']?.trim() || '';
  const first = raw.split(/[;,\s]+/)[0].replace(/^mailto:/i, '');
  return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(first) ? first.toLowerCase() : '';
}

export function extractOsmWebsite(
  tags: Record<string, string | undefined> | undefined,
): string {
  const raw =
    tags?.website?.trim() || tags?.['contact:website']?.trim() || tags?.url?.trim() || '';
  const first = raw.split(/[;\s]+/)[0];
  if (!first) return '';
  return /^https?:\/\//i.test(first) ? first : `https://${first}`;
}

export function parseOverpassResponse(
  data: OverpassResponse,
  origin: Coordinates,
  allowedCategories: FacilityCategory[],
): Lead[] {
  const elements = data.elements ?? [];
  const allowedSet = new Set<FacilityCategory>(allowedCategories);
  const seenIds = new Set<string>();
  const leads: Lead[] = [];

  for (const el of elements) {
    const lat = el.lat ?? el.center?.lat;
    const lng = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lng !== 'number') continue;

    const category = classifyOsmElement(el.tags);
    if (!category || !allowedSet.has(category)) continue;

    const id = `osm-${el.type}-${el.id}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const rawName =
      el.tags?.name?.trim() ||
      el.tags?.['official_name']?.trim() ||
      `Unnamed ${category}`;

    const distanceMiles = haversineDistanceMiles(origin, { lat, lng });

    leads.push({
      id,
      name: rawName,
      category,
      address: formatOsmAddress(el.tags),
      phone: extractOsmPhone(el.tags),
      email: extractOsmEmail(el.tags),
      website: extractOsmWebsite(el.tags),
      lat,
      lng,
      distanceMiles,
      osmType: el.type,
      osmId: el.id,
    });
  }

  return leads.sort((a, b) => a.distanceMiles - b.distanceMiles);
}

export function makeOverpassCacheKey(
  center: Coordinates,
  radiusMiles: number,
  categories: FacilityCategory[],
): string {
  const sorted = [...categories].sort().join('|');
  return `${center.lat.toFixed(3)},${center.lng.toFixed(3)}:${radiusMiles}:${sorted}`;
}
