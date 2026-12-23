import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Check,
  Globe,
  ListPlus,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Undo2,
  User,
} from 'lucide-react';
import type {
  CallRecord,
  Contact,
  FacilityCategory,
  Lead,
  SolveraLocation,
} from '../types';
import {
  ALL_FACILITY_CATEGORIES,
  buildOverpassQuery,
  haversineDistanceMiles,
  makeOverpassCacheKey,
  milesToMeters,
  parseOverpassResponse,
  type OverpassResponse,
} from '../utils/geo';
import { apiFetch } from '../utils/api';
import {
  getCachedOverpassLeads,
  setCachedOverpassLeads,
} from '../utils/storage';
import { getFallbackDirectoryLeads } from '../data/seedData';
import { buildSearchDocument, groupCallsByLead, matchesSearch } from '../utils/search';

interface FindLeadsScreenProps {
  solveraLocation: SolveraLocation;
  savedLeadIds: Set<string>;
  savedLeads: Lead[];
  contacts: Contact[];
  calls: CallRecord[];
  onUpdateLead: (lead: Lead) => void;
  onAddLeadToContacts: (lead: Lead) => void;
  /** Returns the ids that were newly added. */
  onAddLeadsToContacts: (leads: Lead[]) => string[];
  onRemoveContacts: (leadIds: string[]) => void;
  onOpenContactInCrm: (leadId: string) => void;
  onCallLead: (lead: Lead) => void;
}

const CATEGORY_PIN_COLOR: Record<FacilityCategory, string> = {
  SNF: '#C78F22',
  Hospital: '#0C2E3E',
  'Rehabilitation center': '#3E6B5C',
  'Jail / correctional facility': '#5F6F76',
};

function createCirclePinIcon(color: string, isHome = false): L.DivIcon {
  const size = isHome ? 28 : 18;
  const inner = isHome
    ? `<div style="width:28px;height:28px;border-radius:9999px;background:#0C2E3E;border:3px solid #D69D2F;box-shadow:0 3px 10px rgba(8,39,53,0.4);display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-family:Georgia,serif;font-weight:700;font-size:13px;">S</div>`
    : `<div style="width:18px;height:18px;border-radius:9999px;background:${color};border:2.5px solid #FFFFFF;box-shadow:0 2px 6px rgba(12,46,62,0.35);"></div>`;
  return L.divIcon({
    className: 'solvera-custom-pin',
    html: inner,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
  });
}

export function FindLeadsScreen({
  solveraLocation,
  savedLeadIds,
  savedLeads,
  contacts,
  calls,
  onUpdateLead,
  onAddLeadToContacts,
  onAddLeadsToContacts,
  onRemoveContacts,
  onOpenContactInCrm,
  onCallLead,
}: FindLeadsScreenProps) {
  const [radiusMiles, setRadiusMiles] = useState<number>(6);
  const [selectedCategories, setSelectedCategories] = useState<FacilityCategory[]>([
    ...ALL_FACILITY_CATEGORIES,
  ]);
  const [results, setResults] = useState<Lead[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [notice, setNotice] = useState<string>('');
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [editingLeadId, setEditingLeadId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    address: string;
    phone: string;
    email: string;
    website: string;
  }>({
    address: '',
    phone: '',
    email: '',
    website: '',
  });
  const [showManualForm, setShowManualForm] = useState<boolean>(false);
  const [manualDraft, setManualDraft] = useState<{
    name: string;
    category: FacilityCategory;
    address: string;
    phone: string;
  }>({
    name: '',
    category: 'SNF',
    address: '',
    phone: '',
  });
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const [bulkAdded, setBulkAdded] = useState<string[] | null>(null);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const radiusCircleRef = useRef<L.Circle | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const lastOverpassHitRef = useRef<number>(0);

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [solveraLocation.lat, solveraLocation.lng],
      zoom: 12,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const markersLayer = L.layerGroup().addTo(map);
    markersLayerRef.current = markersLayer;
    mapRef.current = map;

    return () => {
      map.stop();
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      radiusCircleRef.current = null;
    };
  }, []);

  // Update Solvera pin and radius circle whenever center or radius changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (radiusCircleRef.current) {
      radiusCircleRef.current.remove();
    }

    const circle = L.circle([solveraLocation.lat, solveraLocation.lng], {
      radius: milesToMeters(radiusMiles),
      color: '#C78F22',
      weight: 2,
      fillColor: '#D69D2F',
      fillOpacity: 0.09,
    }).addTo(map);
    radiusCircleRef.current = circle;

    map.fitBounds(circle.getBounds(), {
      padding: [24, 24],
      maxZoom: 13,
      animate: false,
    });
  }, [solveraLocation.lat, solveraLocation.lng, radiusMiles]);

  // Query Overpass API (with localStorage caching + throttle + fallback directory)
  useEffect(() => {
    let cancelled = false;

    if (selectedCategories.length === 0) {
      setResults([]);
      setNotice('Select at least one facility category to search nearby.');
      return;
    }

    const cacheKey = makeOverpassCacheKey(
      solveraLocation,
      radiusMiles,
      selectedCategories,
    );
    const cached = getCachedOverpassLeads(cacheKey);
    if (cached) {
      setResults(cached);
      setNotice(
        `Showing ${cached.length} cached OpenStreetMap facilities within ${radiusMiles} miles.`,
      );
      return;
    }

    const timer = window.setTimeout(async () => {
      if (cancelled) return;
      setLoading(true);
      setNotice('');

      const query = buildOverpassQuery(
        solveraLocation,
        radiusMiles,
        selectedCategories,
      );

      // Client-side fair-use throttle (at least 900ms spacing)
      const sinceLast = Date.now() - lastOverpassHitRef.current;
      if (sinceLast < 900) {
        await new Promise((r) => setTimeout(r, 900 - sinceLast));
      }
      lastOverpassHitRef.current = Date.now();

      try {
        const res = await apiFetch('/api/osm/overpass', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query }),
        });

        if (!res.ok) {
          throw new Error(`Overpass returned HTTP ${res.status}`);
        }

        const data = (await res.json()) as OverpassResponse & {
          upstreamUnavailable?: boolean;
        };
        if (cancelled) return;

        if (data.upstreamUnavailable) {
          throw new Error('Overpass upstream unavailable');
        }

        const parsed = parseOverpassResponse(
          data,
          solveraLocation,
          selectedCategories,
        );

        setCachedOverpassLeads(cacheKey, parsed);
        setResults(parsed);
        if (parsed.length === 0) {
          setNotice(
            `No tagged facilities returned by OpenStreetMap within ${radiusMiles} miles for these categories. Try expanding the radius or add a facility manually.`,
          );
        } else {
          setNotice(
            `Found ${parsed.length} OpenStreetMap facilities within ${radiusMiles} miles of Solvera.`,
          );
        }
      } catch {
        if (cancelled) return;
        // Graceful fallback to local Bellflower senior-care directory filtered by radius & categories
        const fallback = getFallbackDirectoryLeads(solveraLocation).filter(
          (item) =>
            item.distanceMiles <= radiusMiles &&
            selectedCategories.includes(item.category),
        );
        setResults(fallback);
        setNotice(
          `OpenStreetMap Overpass is temporarily unavailable; showing ${fallback.length} local Bellflower-area directory facilities within ${radiusMiles} miles.`,
        );
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    solveraLocation.lat,
    solveraLocation.lng,
    radiusMiles,
    selectedCategories,
    refreshTick,
  ]);

  const contactByLeadId = useMemo(
    () => new Map(contacts.map((c) => [c.leadId, c])),
    [contacts],
  );

  const filteredResults = useMemo(() => {
    const savedById = new Map(
      savedLeads.filter((l) => contactByLeadId.has(l.id)).map((l) => [l.id, l]),
    );
    // Saved leads carry the user's edits, so prefer them over the raw OSM result
    const nearby = results.map((lead) => savedById.get(lead.id) ?? lead);
    if (!searchFilter.trim()) return nearby;

    // A search also reaches saved contacts outside the current radius/categories
    const nearbyIds = new Set(nearby.map((l) => l.id));
    const callsByLead = groupCallsByLead(calls);
    return [...nearby, ...[...savedById.values()].filter((l) => !nearbyIds.has(l.id))]
      .filter((lead) =>
        matchesSearch(
          buildSearchDocument(
            lead,
            contactByLeadId.get(lead.id),
            callsByLead.get(lead.id),
          ),
          searchFilter,
        ),
      )
      .sort((a, b) => a.distanceMiles - b.distanceMiles);
  }, [results, searchFilter, savedLeads, contactByLeadId, calls]);

  // Render map pins for Solvera + filtered leads
  useEffect(() => {
    const layer = markersLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    // Solvera home marker
    const homeMarker = L.marker([solveraLocation.lat, solveraLocation.lng], {
      icon: createCirclePinIcon('#0C2E3E', true),
      zIndexOffset: 1000,
    });
    homeMarker.bindPopup(
      `<div style="min-width:190px">
        <div style="font-family:Georgia,serif;font-weight:700;color:#0C2E3E;font-size:14px;">Solvera Recuperative Care</div>
        <div style="font-size:12px;color:#5F6F76;margin-top:3px;">${solveraLocation.address}</div>
        <div style="font-size:11px;color:#B47D12;margin-top:4px;">Origin hub · ${
          solveraLocation.verifiedByNominatim ? 'Verified via Nominatim' : 'Bellflower approx center'
        }</div>
      </div>`,
    );
    homeMarker.addTo(layer);

    for (const lead of filteredResults) {
      const marker = L.marker([lead.lat, lead.lng], {
        icon: createCirclePinIcon(CATEGORY_PIN_COLOR[lead.category]),
      });

      const isSaved = savedLeadIds.has(lead.id);
      const container = document.createElement('div');
      container.style.minWidth = '200px';
      container.innerHTML = `
        <div style="font-family:Georgia,serif;font-weight:700;color:#0C2E3E;font-size:14px;">${lead.name.replace(/</g, '&lt;')}</div>
        <div style="font-size:12px;color:#5F6F76;margin-top:2px;">${lead.category} · ${lead.distanceMiles.toFixed(2)} mi</div>
        <div style="font-size:12px;color:#26363D;margin-top:4px;">${
          lead.address ? lead.address.replace(/</g, '&lt;') : 'Address missing in OSM'
        }</div>
        <div style="font-size:12px;color:#26363D;margin-top:2px;">${
          lead.phone ? lead.phone.replace(/</g, '&lt;') : 'Phone missing in OSM'
        }</div>
      `;

      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.textContent = isSaved ? 'Open in Contact List' : 'Add to contact list';
      actionBtn.style.cssText = isSaved
        ? 'margin-top:8px;padding:5px 10px;border-radius:6px;border:1px solid #0C2E3E;background:#FFFFFF;color:#0C2E3E;font-size:12px;font-weight:600;cursor:pointer;'
        : 'margin-top:8px;padding:5px 10px;border-radius:6px;border:none;background:#C78F22;color:#FFFFFF;font-size:12px;font-weight:600;cursor:pointer;';
      actionBtn.onclick = () => {
        if (savedLeadIds.has(lead.id)) {
          onOpenContactInCrm(lead.id);
        } else {
          onAddLeadToContacts(lead);
        }
      };
      container.appendChild(actionBtn);

      marker.bindPopup(container);
      marker.on('click', () => setSelectedLeadId(lead.id));
      marker.addTo(layer);
    }
  }, [filteredResults, solveraLocation, savedLeadIds]);

  const unsavedResults = filteredResults.filter((lead) => !savedLeadIds.has(lead.id));

  const handleAddAll = () => {
    if (unsavedResults.length === 0) return;
    setBulkAdded(onAddLeadsToContacts(unsavedResults));
  };

  const handleUndoAddAll = () => {
    if (!bulkAdded) return;
    onRemoveContacts(bulkAdded);
    setBulkAdded(null);
  };

  const toggleCategory = (cat: FacilityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const handleSaveInlineEdit = (lead: Lead) => {
    const updated: Lead = {
      ...lead,
      address: editDraft.address.trim(),
      phone: editDraft.phone.trim(),
      email: editDraft.email.trim(),
      website: editDraft.website.trim(),
    };
    setResults((prev) => prev.map((item) => (item.id === lead.id ? updated : item)));
    if (savedLeadIds.has(lead.id)) {
      onUpdateLead(updated);
    }
    setEditingLeadId(null);
  };

  const handleCreateManualLead = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualDraft.name.trim()) return;
    const jitterLat = solveraLocation.lat + 0.008;
    const jitterLng = solveraLocation.lng - 0.006;
    const newLead: Lead = {
      id: `manual-${Date.now()}`,
      name: manualDraft.name.trim(),
      category: manualDraft.category,
      address: manualDraft.address.trim(),
      phone: manualDraft.phone.trim(),
      lat: jitterLat,
      lng: jitterLng,
      distanceMiles: haversineDistanceMiles(solveraLocation, {
        lat: jitterLat,
        lng: jitterLng,
      }),
      isManual: true,
    };
    onAddLeadToContacts(newLead);
    setResults((prev) =>
      [newLead, ...prev].sort((a, b) => a.distanceMiles - b.distanceMiles),
    );
    setManualDraft({ name: '', category: 'SNF', address: '', phone: '' });
    setShowManualForm(false);
  };

  return (
    <section aria-labelledby="find-leads-heading" className="space-y-5">
      {/* Control bar */}
      <div className="bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <h1
              id="find-leads-heading"
              className="text-2xl font-semibold text-[#0C2E3E]"
            >
              Find Nearby Referral Sources
            </h1>
            <p className="text-sm text-[#5F6F76] mt-0.5">
              Centered on Solvera Recuperative Care · {solveraLocation.address} (
              {solveraLocation.lat.toFixed(3)}, {solveraLocation.lng.toFixed(3)})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setRefreshTick((t) => t + 1);
              }}
              className="solvera-secondary-btn inline-flex items-center gap-2 px-3.5 py-2 text-sm rounded-lg whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Refresh OSM</span>
            </button>
            <button
              type="button"
              onClick={() => setShowManualForm((v) => !v)}
              className="solvera-primary-btn inline-flex items-center gap-2 px-4 py-2 text-sm rounded-lg whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Add Facility Manually</span>
            </button>
          </div>
        </div>

        {/* Radius Slider + Category Checkboxes */}
        <div className="pt-4 border-t border-[#E8DED0] grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
          <div className="lg:col-span-4 space-y-1.5">
            <div className="flex items-center justify-between text-sm">
              <label
                htmlFor="radius-slider"
                className="font-medium text-[#0C2E3E] inline-flex items-center gap-1.5"
              >
                <SlidersHorizontal className="w-4 h-4 text-[#C78F22]" aria-hidden="true" />
                Search radius
              </label>
              <span className="font-mono text-sm font-semibold text-[#0C2E3E] tabular-nums">
                {radiusMiles} miles
              </span>
            </div>
            <input
              id="radius-slider"
              type="range"
              min={3}
              max={50}
              step={1}
              value={radiusMiles}
              onChange={(e) => setRadiusMiles(Number(e.target.value))}
              className="w-full accent-[#C78F22] cursor-pointer"
            />
            <div className="flex justify-between text-xs text-[#5F6F76] tabular-nums">
              <span>3 mi</span>
              <span>25 mi</span>
              <span>50 mi</span>
            </div>
          </div>

          <fieldset className="lg:col-span-8">
            <legend className="text-xs font-medium text-[#5F6F76] mb-2">
              OpenStreetMap facility categories
            </legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {ALL_FACILITY_CATEGORIES.map((category) => {
                const checked = selectedCategories.includes(category);
                return (
                  <label
                    key={category}
                    className="inline-flex items-center gap-2 text-sm text-[#26363D] cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCategory(category)}
                      className="w-4 h-4 rounded accent-[#0C2E3E] cursor-pointer"
                    />
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: CATEGORY_PIN_COLOR[category] }}
                      aria-hidden="true"
                    />
                    <span>{category}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>

        {/* Optional Manual Facility Entry */}
        {showManualForm ? (
          <form
            onSubmit={handleCreateManualLead}
            className="pt-4 border-t border-[#E8DED0] grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
          >
            <div className="md:col-span-2">
              <label
                htmlFor="manual-facility-name"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Facility Name *
              </label>
              <input
                id="manual-facility-name"
                type="text"
                required
                value={manualDraft.name}
                onChange={(e) =>
                  setManualDraft((d) => ({ ...d, name: e.target.value }))
                }
                placeholder="e.g. Norwalk Skilled Nursing"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div>
              <label
                htmlFor="manual-facility-cat"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Category
              </label>
              <select
                id="manual-facility-cat"
                value={manualDraft.category}
                onChange={(e) =>
                  setManualDraft((d) => ({
                    ...d,
                    category: e.target.value as FacilityCategory,
                  }))
                }
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              >
                {ALL_FACILITY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="manual-facility-phone"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Phone
              </label>
              <input
                id="manual-facility-phone"
                type="tel"
                value={manualDraft.phone}
                onChange={(e) =>
                  setManualDraft((d) => ({ ...d, phone: e.target.value }))
                }
                placeholder="(562) 555-0100"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                className="solvera-primary-btn px-4 py-2 text-sm rounded-lg whitespace-nowrap"
              >
                Save Lead
              </button>
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className="solvera-secondary-btn px-3 py-2 text-sm rounded-lg"
              >
                Cancel
              </button>
            </div>
            <div className="md:col-span-5">
              <label
                htmlFor="manual-facility-address"
                className="block text-xs font-medium text-[#0C2E3E] mb-1"
              >
                Street Address
              </label>
              <input
                id="manual-facility-address"
                type="text"
                value={manualDraft.address}
                onChange={(e) =>
                  setManualDraft((d) => ({ ...d, address: e.target.value }))
                }
                placeholder="Street, City, CA ZIP"
                className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>
          </form>
        ) : null}
      </div>

      {/* Main Map + Sorted Leads Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Leaflet Map Panel */}
        <div className="lg:col-span-7 bg-[#FFFFFF] border border-[#E8DED0] rounded-xl overflow-hidden flex flex-col min-h-[420px] lg:min-h-[600px]">
          <div className="px-4 py-3 border-b border-[#E8DED0] flex flex-wrap items-center justify-between gap-2 bg-[#F4EEE4]/60">
            <span className="text-xs font-medium text-[#0C2E3E]">
              OpenStreetMap Radius View · Bellflower &amp; Surrounding Cities
            </span>
            <span className="text-xs text-[#5F6F76] tabular-nums">
              {loading
                ? 'Querying Overpass API...'
                : `${filteredResults.length} facilities plotted`}
            </span>
          </div>
          <div
            ref={mapContainerRef}
            data-testid="leads-map"
            className="w-full flex-1 min-h-[380px]"
          />
        </div>

        {/* Sorted Results Side Panel */}
        <div className="lg:col-span-5 bg-[#FFFFFF] border border-[#E8DED0] rounded-xl flex flex-col max-h-[640px]">
          <div className="p-4 border-b border-[#E8DED0] space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-[#0C2E3E]">
                  Nearby Facilities
                </h2>
                <p className="text-xs text-[#5F6F76]">Sorted by distance</p>
              </div>
              <button
                type="button"
                onClick={handleAddAll}
                disabled={unsavedResults.length === 0}
                title="Adds every facility in this list that isn't saved yet. Narrow it first with the search box or filters."
                className="solvera-primary-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg whitespace-nowrap shrink-0"
              >
                <ListPlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {filteredResults.length > 0 && unsavedResults.length === 0
                    ? 'All added'
                    : `Add all (${unsavedResults.length})`}
                </span>
              </button>
            </div>

            <div role="status">
              {bulkAdded ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs rounded-lg bg-[#2D6A4F]/10 text-[#2D6A4F]">
                  <span>
                    Added {bulkAdded.length} facilit{bulkAdded.length === 1 ? 'y' : 'ies'} to
                    your contact list.
                  </span>
                  <span className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handleUndoAddAll}
                      className="inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
                    >
                      <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Undo
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkAdded(null)}
                      className="text-[#5F6F76] hover:text-[#0C2E3E]"
                    >
                      Dismiss
                    </button>
                  </span>
                </div>
              ) : null}
            </div>

            <div className="relative">
              <Search
                className="w-4 h-4 text-[#5F6F76] absolute left-3 top-1/2 -translate-y-1/2"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search facilities and case managers"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Search case manager, facility, city, phone..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
              />
            </div>

            {notice ? (
              <p className="text-xs text-[#5F6F76] leading-relaxed">{notice}</p>
            ) : null}
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[#E8DED0]">
            {loading && filteredResults.length === 0 ? (
              <div className="p-6 space-y-4">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="animate-pulse space-y-2">
                    <div className="h-4 bg-[#F4EEE4] rounded w-3/4" />
                    <div className="h-3 bg-[#F4EEE4] rounded w-1/2" />
                    <div className="h-3 bg-[#F4EEE4] rounded w-2/3" />
                  </div>
                ))}
              </div>
            ) : filteredResults.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-[#0C2E3E]">
                  No facilities match your current filters
                </p>
                <p className="text-xs text-[#5F6F76]">
                  Increase the radius slider up to 50 miles, enable more OSM
                  categories, or add a facility manually.
                </p>
              </div>
            ) : (
              filteredResults.map((lead) => {
                const isSaved = savedLeadIds.has(lead.id);
                const isSelected = selectedLeadId === lead.id;
                const isEditing = editingLeadId === lead.id;
                const contact = contactByLeadId.get(lead.id);
                const hasMissingFields = !lead.address || !lead.phone;

                return (
                  <article
                    key={lead.id}
                    className={`p-4 transition-colors ${
                      isSelected ? 'bg-[#F4EEE4]/70' : 'hover:bg-[#FBF8F1]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedLeadId(lead.id);
                          mapRef.current?.setView([lead.lat, lead.lng], 14, {
                            animate: true,
                          });
                        }}
                        className="text-left group focus-visible:outline-2 focus-visible:outline-[#C78F22] rounded"
                      >
                        <h3 className="text-base font-semibold text-[#0C2E3E] group-hover:text-[#B47D12] transition-colors">
                          {lead.name}
                        </h3>
                      </button>
                      <span className="font-mono text-xs font-medium text-[#0C2E3E] tabular-nums shrink-0">
                        {lead.distanceMiles.toFixed(2)} mi
                      </span>
                    </div>

                    <div className="mt-1 flex items-center gap-2 text-xs text-[#5F6F76]">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: CATEGORY_PIN_COLOR[lead.category] }}
                        aria-hidden="true"
                      />
                      <span>{lead.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {lead.isManual
                          ? 'Manual entry'
                          : lead.isSeeded
                            ? 'Local directory'
                            : 'OpenStreetMap'}
                      </span>
                    </div>

                    {contact?.caseManagerName ? (
                      <div className="mt-2 flex items-start gap-1.5 text-xs text-[#26363D]">
                        <User
                          className="w-3.5 h-3.5 text-[#5F6F76] mt-0.5 shrink-0"
                          aria-hidden="true"
                        />
                        <span>
                          <span className="font-medium text-[#0C2E3E]">
                            {contact.caseManagerName}
                          </span>
                          {contact.title ? ` · ${contact.title}` : ''}
                        </span>
                      </div>
                    ) : null}

                    {isEditing ? (
                      <div className="mt-3 p-3 bg-[#FBF8F1] border border-[#E8DED0] rounded-lg space-y-2.5">
                        <div>
                          <label className="block text-xs font-medium text-[#0C2E3E] mb-1">
                            Address
                          </label>
                          <input
                            type="text"
                            value={editDraft.address}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, address: e.target.value }))
                            }
                            placeholder="Enter street address..."
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FFFFFF] border border-[#E8DED0] rounded focus:outline-none focus:border-[#0C2E3E]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#0C2E3E] mb-1">
                            Phone
                          </label>
                          <input
                            type="tel"
                            value={editDraft.phone}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, phone: e.target.value }))
                            }
                            placeholder="(562) 555-0100"
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FFFFFF] border border-[#E8DED0] rounded focus:outline-none focus:border-[#0C2E3E]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#0C2E3E] mb-1">
                            Email
                          </label>
                          <input
                            type="email"
                            value={editDraft.email}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, email: e.target.value }))
                            }
                            placeholder="admissions@facility.org"
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FFFFFF] border border-[#E8DED0] rounded focus:outline-none focus:border-[#0C2E3E]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#0C2E3E] mb-1">
                            Website
                          </label>
                          <input
                            type="url"
                            value={editDraft.website}
                            onChange={(e) =>
                              setEditDraft((d) => ({ ...d, website: e.target.value }))
                            }
                            placeholder="https://facility.org"
                            className="w-full px-2.5 py-1.5 text-xs bg-[#FFFFFF] border border-[#E8DED0] rounded focus:outline-none focus:border-[#0C2E3E]"
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleSaveInlineEdit(lead)}
                            className="solvera-primary-btn px-3 py-1.5 text-xs rounded-md"
                          >
                            Save details
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingLeadId(null)}
                            className="solvera-secondary-btn px-3 py-1.5 text-xs rounded-md"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2.5 space-y-1 text-xs text-[#26363D]">
                        <div className="flex items-start gap-1.5">
                          <MapPin
                            className="w-3.5 h-3.5 text-[#5F6F76] mt-0.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>
                            {lead.address || (
                              <span className="italic text-[#5F6F76]">
                                Address missing in OSM — fill in manually
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <Phone
                            className="w-3.5 h-3.5 text-[#5F6F76] shrink-0"
                            aria-hidden="true"
                          />
                          <span className="tabular-nums">
                            {lead.phone || (
                              <span className="italic text-[#5F6F76]">
                                Phone missing in OSM — fill in manually
                              </span>
                            )}
                          </span>
                        </div>
                        {lead.email || contact?.email ? (
                          <div className="flex items-center gap-1.5">
                            <Mail className="w-3.5 h-3.5 text-[#5F6F76] shrink-0" aria-hidden="true" />
                            <a
                              href={`mailto:${contact?.email || lead.email}`}
                              className="truncate hover:text-[#B47D12] hover:underline"
                            >
                              {contact?.email || lead.email}
                            </a>
                          </div>
                        ) : null}
                        {lead.website ? (
                          <div className="flex items-center gap-1.5">
                            <Globe className="w-3.5 h-3.5 text-[#5F6F76] shrink-0" aria-hidden="true" />
                            <a
                              href={lead.website}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="truncate hover:text-[#B47D12] hover:underline"
                            >
                              {lead.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
                            </a>
                          </div>
                        ) : null}
                      </div>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {isSaved ? (
                        <>
                          <button
                            type="button"
                            onClick={() => onOpenContactInCrm(lead.id)}
                            className="solvera-secondary-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg"
                          >
                            <Check className="w-3.5 h-3.5 text-[#3E6B5C]" aria-hidden="true" />
                            <span>In Contact List</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onCallLead(lead)}
                            className="solvera-primary-btn px-3 py-1.5 text-xs rounded-lg"
                          >
                            Call
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onAddLeadToContacts(lead)}
                          className="solvera-primary-btn px-3 py-1.5 text-xs rounded-lg"
                        >
                          Add to contact list
                        </button>
                      )}

                      {!isEditing ? (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingLeadId(lead.id);
                            setEditDraft({
                              address: lead.address,
                              phone: lead.phone,
                              email: lead.email ?? '',
                              website: lead.website ?? '',
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#5F6F76] hover:text-[#0C2E3E] rounded-lg transition-colors"
                        >
                          <Pencil className="w-3 h-3" aria-hidden="true" />
                          <span>
                            {hasMissingFields ? 'Fill missing info' : 'Edit info'}
                          </span>
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
