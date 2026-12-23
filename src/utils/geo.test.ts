import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOverpassQuery,
  classifyOsmElement,
  extractOsmEmail,
  extractOsmPhone,
  extractOsmWebsite,
  formatOsmAddress,
  haversineDistanceMiles,
  milesToMeters,
  parseOverpassResponse,
  SOLVERA_FALLBACK_COORDS,
} from './geo';

test('milesToMeters converts 5 miles accurately', () => {
  assert.equal(milesToMeters(5), 8047);
});

test('haversineDistanceMiles returns 0 for identical coordinates and accurate Bellflower-to-Downey distance', () => {
  assert.equal(
    haversineDistanceMiles(SOLVERA_FALLBACK_COORDS, SOLVERA_FALLBACK_COORDS),
    0,
  );
  const dist = haversineDistanceMiles(SOLVERA_FALLBACK_COORDS, {
    lat: 33.9182,
    lng: -118.1338,
  });
  assert.ok(dist > 1.8 && dist < 2.5, `Expected ~2.1 miles, got ${dist}`);
});

test('buildOverpassQuery includes requested OSM tags and radius', () => {
  const query = buildOverpassQuery(SOLVERA_FALLBACK_COORDS, 10, [
    'SNF',
    'Hospital',
    'Jail / correctional facility',
  ]);
  assert.ok(query.includes('around:16093,33.888000,-118.127000'));
  assert.ok(query.includes('"amenity"="nursing_home"'));
  assert.ok(query.includes('"healthcare"="nursing"'));
  assert.ok(query.includes('"amenity"="hospital"'));
  assert.ok(query.includes('"amenity"="prison"'));
  assert.ok(!query.includes('"healthcare"="rehabilitation"'));
});

test('buildOverpassQuery returns empty string when no categories are selected', () => {
  assert.equal(buildOverpassQuery(SOLVERA_FALLBACK_COORDS, 5, []), '');
});

test('classifyOsmElement maps SNF, Hospital, Rehab, and Jail tags properly', () => {
  assert.equal(classifyOsmElement({ amenity: 'nursing_home' }), 'SNF');
  assert.equal(classifyOsmElement({ healthcare: 'nursing' }), 'SNF');
  assert.equal(classifyOsmElement({ amenity: 'hospital' }), 'Hospital');
  assert.equal(
    classifyOsmElement({ healthcare: 'rehabilitation' }),
    'Rehabilitation center',
  );
  assert.equal(
    classifyOsmElement({ amenity: 'clinic', name: 'Bellflower Rehab Clinic' }),
    'Rehabilitation center',
  );
  assert.equal(
    classifyOsmElement({ amenity: 'clinic', name: 'General Dental Clinic' }),
    null,
  );
  assert.equal(
    classifyOsmElement({ amenity: 'prison' }),
    'Jail / correctional facility',
  );
});

test('formatOsmAddress and extractOsmPhone handle partial and complete OSM tags', () => {
  assert.equal(
    formatOsmAddress({
      'addr:housenumber': '9275',
      'addr:street': 'Van Ruiten St',
      'addr:city': 'Bellflower',
      'addr:state': 'CA',
      'addr:postcode': '90706',
    }),
    '9275 Van Ruiten St, Bellflower, CA 90706',
  );
  assert.equal(formatOsmAddress({}), '');
  assert.equal(
    extractOsmPhone({ 'contact:phone': '+1 562 555 0100' }),
    '+1 562 555 0100',
  );
  assert.equal(extractOsmPhone({}), '');
  assert.equal(extractOsmEmail({ email: 'Intake@Facility.org; other@x.org' }), 'intake@facility.org');
  assert.equal(extractOsmEmail({ 'contact:email': 'not an email' }), '');
  assert.equal(extractOsmWebsite({ website: 'facility.org' }), 'https://facility.org');
  assert.equal(extractOsmWebsite({ 'contact:website': 'http://a.org/x;https://b.org' }), 'http://a.org/x');
  assert.equal(extractOsmWebsite({}), '');
});

test('parseOverpassResponse deduplicates, filters, and sorts by distance ascending', () => {
  const parsed = parseOverpassResponse(
    {
      elements: [
        {
          type: 'way',
          id: 202,
          center: { lat: 33.92, lng: undefined } as unknown as {
            lat: number;
            lon: number;
          },
          tags: { amenity: 'hospital', name: 'Broken' },
        },
        {
          type: 'node',
          id: 101,
          lat: 33.93,
          lon: -118.13,
          tags: { amenity: 'hospital', name: 'Farther Hospital' },
        },
        {
          type: 'way',
          id: 102,
          center: { lat: 33.89, lon: -118.12 },
          tags: { amenity: 'nursing_home', name: 'Closer SNF', phone: '562-555-0123' },
        },
        {
          type: 'way',
          id: 102,
          center: { lat: 33.89, lon: -118.12 },
          tags: { amenity: 'nursing_home', name: 'Closer SNF' },
        },
      ],
    },
    SOLVERA_FALLBACK_COORDS,
    ['SNF', 'Hospital'],
  );

  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].name, 'Closer SNF');
  assert.equal(parsed[0].category, 'SNF');
  assert.equal(parsed[0].phone, '562-555-0123');
  assert.equal(parsed[1].name, 'Farther Hospital');
  assert.ok(parsed[0].distanceMiles < parsed[1].distanceMiles);
});
