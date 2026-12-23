import type { Coordinates, Lead } from '../types';
import { haversineDistanceMiles } from '../utils/geo';

function withDistance(
  item: Omit<Lead, 'distanceMiles'>,
  origin: Coordinates,
): Lead {
  return {
    ...item,
    distanceMiles: haversineDistanceMiles(origin, { lat: item.lat, lng: item.lng }),
  };
}

export function getFallbackDirectoryLeads(origin: Coordinates): Lead[] {
  // Shown only when OpenStreetMap is unreachable. Check details before calling.
  const raw: Array<Omit<Lead, 'distanceMiles'>> = [
    {
      id: 'dir-piho-downey',
      name: 'PIH Health Downey Hospital',
      category: 'Hospital',
      address: '11500 Brookshire Ave, Downey, CA 90241',
      phone: '(562) 904-5000',
      lat: 33.9371,
      lng: -118.1333,
      isSeeded: true,
    },
    {
      id: 'dir-bellflower-convalescent',
      name: 'Bellflower Convalescent Hospital',
      category: 'SNF',
      address: '9710 Artesia Blvd, Bellflower, CA 90706',
      phone: '(562) 866-9091',
      lat: 33.8732,
      lng: -118.1268,
      isSeeded: true,
    },
    {
      id: 'dir-paramount-snf',
      name: 'Paramount Convalescent Hospital',
      category: 'SNF',
      address: '8558 Rosecrans Ave, Paramount, CA 90723',
      phone: '(562) 634-6877',
      lat: 33.9031,
      lng: -118.1516,
      isSeeded: true,
    },
    {
      id: 'dir-rancho-los-amigos',
      name: 'Rancho Los Amigos National Rehabilitation Center',
      category: 'Rehabilitation center',
      address: '7601 Imperial Hwy, Downey, CA 90242',
      phone: '(562) 385-7111',
      lat: 33.9277,
      lng: -118.1573,
      isSeeded: true,
    },
    {
      id: 'dir-norwalk-correctional',
      name: 'Century Regional Detention Facility (Medical Re-entry)',
      category: 'Jail / correctional facility',
      address: '11705 Alameda St, Lynwood, CA 90262',
      phone: '(323) 568-4500',
      lat: 33.9255,
      lng: -118.2212,
      isSeeded: true,
    },
  ];
  return raw
    .map((item) => withDistance(item, origin))
    .sort((a, b) => a.distanceMiles - b.distanceMiles);
}
