import { projectToWorldPx, unprojectFromWorldPx } from "../map/clustering.js";

const EARTH_RADIUS_KM = 6371;
const distanceKm = (lat1, lng1, lat2, lng2) => {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return Infinity;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/**
 * Standard open-source place autocomplete powered by Photon (OpenStreetMap + OpenSearch),
 * with endpoint failover, short-term query caching, place-only layer filtering,
 * hierarchy-aware ranking, deduplication, and safe camera framing.
 */

const DEFAULT_PHOTON_ENDPOINTS = [
  "https://geocode.versatiles.org/api",
  "https://photon.komoot.io/api",
];

const PHOTON_LAYERS = ["country", "state", "county", "city", "district"];
const PHOTON_FETCH_LIMIT = 18;
const ENDPOINT_TIMEOUT_MS = 4500;
const ENDPOINT_COOLDOWN_MS = 2 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_RETURNED_PLACES = 10;

const ALLOWED_OSM_KEYS = new Set(["place", "boundary"]);
const EXCLUDED_OSM_VALUES = new Set([
  "hamlet",
  "isolated_dwelling",
  "farm",
  "allotments",
  "plot",
  "city_block",
  "quarter",
  "neighbourhood",
  "neighborhood",
  "square",
  "islet",
  "sea",
  "ocean",
]);

const NOMINATIM_ALLOWED_ADDRESSTYPES = new Set([
  "country",
  "state",
  "province",
  "territory",
  "region",
  "county",
  "city",
  "municipality",
  "town",
  "borough",
  "suburb",
  "district",
  "village",
]);

const LAND_MIN_LNG = -178;
const LAND_MAX_LNG = 178;
const LAND_MIN_LAT = -60;
const LAND_MAX_LAT = 82;

const queryCache = new Map();
const endpointFailureTimestamps = new Map();

const getConfiguredPhotonEndpoints = () => {
  const custom =
    typeof import.meta !== "undefined" && import.meta.env?.VITE_PHOTON_URL
      ? String(import.meta.env.VITE_PHOTON_URL).trim().replace(/\/+$/, "")
      : "";
  if (custom) {
    return [custom, ...DEFAULT_PHOTON_ENDPOINTS.filter((url) => url !== custom)];
  }
  return DEFAULT_PHOTON_ENDPOINTS;
};

export const normalizeSearchText = (value) =>
  (value || "")
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const tokenize = (value) => normalizeSearchText(value).split(" ").filter(Boolean);

const boundedEditDistance = (a, b, maxDist = 2) => {
  if (a === b) return 0;
  const lenA = a.length;
  const lenB = b.length;
  if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;

  let prev = new Array(lenB + 1);
  let curr = new Array(lenB + 1);
  for (let j = 0; j <= lenB; j += 1) prev[j] = j;

  for (let i = 1; i <= lenA; i += 1) {
    curr[0] = i;
    let rowMin = curr[0];
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= lenB; j += 1) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    [prev, curr] = [curr, prev];
  }

  return prev[lenB];
};

const tokenMatchesWord = (queryToken, word, allowTypo = true) => {
  if (!queryToken || !word) return false;
  if (word.startsWith(queryToken)) return true;
  // Allow light typo tolerance on longer tokens (e.g. "chcago" -> "chicago", "austrlia" -> "australia")
  if (allowTypo && queryToken.length >= 5 && word.length >= 4) {
    const compareSlice = word.slice(0, Math.min(word.length, queryToken.length + 1));
    if (queryToken[0] === compareSlice[0] && boundedEditDistance(queryToken, compareSlice, 1) <= 1) {
      return true;
    }
  }
  return false;
};

/**
 * Guard against irrelevant fuzzy noise (e.g. "grocery" -> "Grover", "walmart" -> "Walmara")
 * while keeping genuine prefix matches, comma queries ("Austin, TX"), country codes ("US"),
 * and light typos on major places ("austrlia", "chcago").
 */
const isRelevantToQuery = (rawQuery, candidate) => {
  const queryNorm = normalizeSearchText(rawQuery);
  const queryTokens = queryNorm.split(" ").filter(Boolean);
  if (queryTokens.length === 0) return false;

  const allowTypo = candidate.tier <= 2.5;
  const nameNorm = normalizeSearchText(candidate.name);
  const nameWords = nameNorm.split(" ").filter(Boolean);
  const contextText = [
    candidate.name,
    candidate.city,
    candidate.county,
    candidate.state,
    candidate.country,
    candidate.countryCode,
  ]
    .filter(Boolean)
    .join(" ");
  const allWords = tokenize(contextText);

  // Common 2-letter / 3-letter country code check (e.g. "US" / "USA" -> United States, "CA" -> Canada)
  const countryCodeLower = (candidate.countryCode || "").toLowerCase();
  if (queryTokens.length === 1) {
    const tok = queryTokens[0];
    if (tok === countryCodeLower && candidate.placeType === "country") {
      return true;
    }
    if (tok === "usa" && countryCodeLower === "us" && candidate.placeType === "country") {
      return true;
    }
    if ((tok === "uk" || tok === "gb") && countryCodeLower === "gb" && candidate.placeType === "country") {
      return true;
    }
    if (nameNorm.startsWith(tok)) return true;
    if (nameWords.some((word) => tokenMatchesWord(tok, word, allowTypo))) return true;
    // Allow country/state matches where the token matches an alternate indexed name if Photon put it in top 3
    if (
      (candidate.placeType === "country" || candidate.placeType === "state") &&
      candidate.providerRank < 3 &&
      allWords.some((word) => tokenMatchesWord(tok, word, allowTypo))
    ) {
      return true;
    }
    return false;
  }

  // Multi-word query (e.g. "San Fran", "Austin TX", "New York", "Portland OR")
  const primaryMatches = nameWords.some((word) => tokenMatchesWord(queryTokens[0], word, allowTypo));
  if (!primaryMatches && !nameNorm.includes(queryTokens[0])) {
    // Allow if all tokens match somewhere in the full name/context (e.g. "West New York" for "New York")
    return queryTokens.every((tok) => allWords.some((word) => tokenMatchesWord(tok, word, allowTypo)));
  }

  // Every query token should either match a word in the candidate context or be a short state/region code (e.g. "TX", "OR", "ON")
  let matchedCount = 0;
  for (const tok of queryTokens) {
    if (
      allWords.some((word) => tokenMatchesWord(tok, word, allowTypo)) ||
      (tok.length === 2 && (candidate.state || candidate.country))
    ) {
      matchedCount += 1;
    }
  }
  return matchedCount >= queryTokens.length;
};

const classifyPlace = ({ type, osmValue, osmType, hasExtent, providerRank = 99 }) => {
  const layer = (type || "").toLowerCase();
  const val = (osmValue || "").toLowerCase();

  if (layer === "country" || val === "country") {
    return { placeType: "country", placeTypeLabel: "Country", tier: 0 };
  }

  // Check county layer BEFORE osm_value=province so Spanish/Italian provinces (e.g. Barcelona province)
  // classify as county-level rather than state-level and deduplicate cleanly with the city.
  if (layer === "county") {
    const labelMap = {
      province: "Province",
      region: "Region",
      county: "County",
    };
    return {
      placeType: "county",
      placeTypeLabel: labelMap[val] || "County",
      tier: 4,
    };
  }

  if (
    layer === "state" ||
    val === "state" ||
    val === "province" ||
    val === "territory" ||
    val === "region"
  ) {
    // Tokyo is tagged layer=city, osm_value=province in OSM/Photon — treat as major city
    if (layer === "city" && val === "province") {
      return { placeType: "city", placeTypeLabel: "City", tier: 2 };
    }
    const labelMap = {
      province: "Province",
      territory: "Territory",
      region: "Region",
      state: "State",
    };
    return {
      placeType: "state",
      placeTypeLabel: labelMap[val] || "State",
      tier: 1,
    };
  }

  if (layer === "city") {
    if (val === "city") {
      return { placeType: "city", placeTypeLabel: "City", tier: 2 };
    }
    if (val === "town" || val === "municipality") {
      return {
        placeType: "town",
        placeTypeLabel: "Town",
        tier: osmType === "R" && hasExtent ? 3 : 3.5,
      };
    }
    if (val === "village") {
      return { placeType: "village", placeTypeLabel: "Village", tier: 5 };
    }
    if (val === "suburb" || val === "borough") {
      return { placeType: "district", placeTypeLabel: "District", tier: 3.5 };
    }
    return {
      placeType: "city",
      placeTypeLabel: "Place",
      tier: osmType === "R" && hasExtent ? 3.2 : 4.2,
    };
  }

  if (layer === "district") {
    if (val === "village") {
      return { placeType: "village", placeTypeLabel: "Village", tier: 5 };
    }
    if (val === "town") {
      return { placeType: "town", placeTypeLabel: "Town", tier: 3.5 };
    }
    if (val === "city") {
      return { placeType: "city", placeTypeLabel: "City", tier: 2.5 };
    }
    if (val === "borough" || val === "suburb") {
      // Only treat top-ranked OSM relation boroughs (e.g. Brooklyn, Manhattan, Queens)
      // as major places; ordinary neighborhood suburbs stay below cities/towns.
      const isMajorBorough = osmType === "R" && hasExtent && providerRank <= 1;
      return {
        placeType: "district",
        placeTypeLabel: "District",
        tier: isMajorBorough ? 2.4 : 3.8,
      };
    }
    return { placeType: "district", placeTypeLabel: "Area", tier: 4.5 };
  }

  if (val === "county") {
    return { placeType: "county", placeTypeLabel: "County", tier: 4 };
  }

  return { placeType: "city", placeTypeLabel: "Place", tier: 4 };
};

const COUNTY_SUFFIX_REGEX =
  /\b(county|parish|borough|district|province|prefecture|region|shire|canton|oblast|municipality|department|metropolitan)\b/i;

const formatCandidateDisplay = (candidate) => {
  let label = candidate.name;
  if (candidate.placeType === "county" && !COUNTY_SUFFIX_REGEX.test(label)) {
    const cc = (candidate.countryCode || "").toUpperCase();
    if (cc === "US" || cc === "CA" || cc === "GB" || cc === "IE" || cc === "AU") {
      label = `${label} County`;
    }
  }

  const labelLower = label.toLowerCase();
  const subParts = [];
  const pushUnique = (val) => {
    const trimmed = (val || "").toString().trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (lower === labelLower) return;
    if (subParts.some((part) => part.toLowerCase() === lower)) return;
    subParts.push(trimmed);
  };

  if (candidate.placeType === "country") {
    // Countries have no parent region — sublabel stays clean and type badge shows "Country"
  } else if (candidate.placeType === "state") {
    pushUnique(candidate.country);
  } else if (candidate.placeType === "district") {
    pushUnique(candidate.city);
    pushUnique(candidate.state);
    pushUnique(candidate.country);
  } else {
    pushUnique(candidate.state);
    pushUnique(candidate.country);
  }

  return {
    label,
    sublabel: subParts.join(", "),
  };
};

/**
 * Convert a Photon GeoJSON feature into an internal place candidate, or null if excluded.
 */
const parsePhotonFeature = (feature, providerRank) => {
  const props = feature?.properties;
  const coords = feature?.geometry?.coordinates;
  if (!props || !Array.isArray(coords) || coords.length < 2) return null;

  const lng = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const osmKey = (props.osm_key || "").toLowerCase();
  const osmValue = (props.osm_value || "").toLowerCase();
  if (osmKey && !ALLOWED_OSM_KEYS.has(osmKey)) return null;
  if (EXCLUDED_OSM_VALUES.has(osmValue)) return null;

  const name = (props.name || props.city || props.state || props.country || "").toString().trim();
  if (!name) return null;

  // Photon extent order is [minLng, maxLat, maxLng, minLat] -> normalize to [south, north, west, east]
  let boundingbox = null;
  if (Array.isArray(props.extent) && props.extent.length === 4) {
    const [west, north, east, south] = props.extent.map(Number);
    if ([south, north, west, east].every(Number.isFinite)) {
      boundingbox = [
        Math.min(south, north),
        Math.max(south, north),
        west,
        east,
      ];
    }
  }

  const osmType = (props.osm_type || "").toUpperCase();
  const hasExtent = Boolean(boundingbox);
  const { placeType, placeTypeLabel, tier } = classifyPlace({
    type: props.type,
    osmValue,
    osmType,
    hasExtent,
    providerRank,
  });

  const candidate = {
    id: `${osmType || "P"}-${props.osm_id ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
    name,
    city: (props.city || "").toString().trim(),
    county: (props.county || "").toString().trim(),
    state: (props.state || "").toString().trim(),
    country: (props.country || "").toString().trim(),
    countryCode: (props.countrycode || "").toString().trim().toUpperCase(),
    lat,
    lng,
    boundingbox,
    osmType,
    osmKey,
    osmValue,
    hasExtent,
    placeType,
    placeTypeLabel,
    tier,
    providerRank,
  };

  const { label, sublabel } = formatCandidateDisplay(candidate);
  return { ...candidate, label, sublabel };
};

/**
 * Convert a Nominatim JSONv2 item into an internal place candidate (fallback only).
 */
const parseNominatimItem = (item, providerRank) => {
  const lat = Number(item?.lat);
  const lng = Number(item?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const category = (item?.category || item?.class || "").toLowerCase();
  const typeVal = (item?.type || "").toLowerCase();
  const addressType = (item?.addresstype || "").toLowerCase();
  if (category && !ALLOWED_OSM_KEYS.has(category)) return null;
  if (EXCLUDED_OSM_VALUES.has(typeVal) || EXCLUDED_OSM_VALUES.has(addressType)) return null;
  if (addressType && !NOMINATIM_ALLOWED_ADDRESSTYPES.has(addressType)) return null;

  const addr = item?.address || {};
  const name = (
    item?.name ||
    addr.city ||
    addr.town ||
    addr.village ||
    addr.state ||
    addr.country ||
    ""
  )
    .toString()
    .trim();
  if (!name) return null;

  let boundingbox = null;
  if (Array.isArray(item?.boundingbox) && item.boundingbox.length === 4) {
    const parsed = item.boundingbox.map(Number);
    if (parsed.every(Number.isFinite)) {
      boundingbox = parsed;
    }
  }

  const osmType = (item?.osm_type || "").slice(0, 1).toUpperCase();
  const mappedLayer =
    addressType === "country"
      ? "country"
      : addressType === "state" || addressType === "province" || addressType === "territory" || addressType === "region"
        ? "state"
        : addressType === "county"
          ? "county"
          : addressType === "borough" || addressType === "suburb" || addressType === "district"
            ? "district"
            : "city";

  const { placeType, placeTypeLabel, tier } = classifyPlace({
    type: mappedLayer,
    osmValue: addressType || typeVal,
    osmType,
    hasExtent: Boolean(boundingbox),
    providerRank,
  });

  const candidate = {
    id: `N-${item.place_id ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
    name,
    city: (addr.city || addr.town || "").toString().trim(),
    county: (addr.county || "").toString().trim(),
    state: (addr.state || addr.region || addr.province || "").toString().trim(),
    country: (addr.country || "").toString().trim(),
    countryCode: (addr.country_code || "").toString().trim().toUpperCase(),
    lat,
    lng,
    boundingbox,
    osmType,
    osmKey: category || "place",
    osmValue: addressType || typeVal,
    hasExtent: Boolean(boundingbox),
    placeType,
    placeTypeLabel,
    tier,
    providerRank,
  };

  const { label, sublabel } = formatCandidateDisplay(candidate);
  return { ...candidate, label, sublabel };
};

const scoreCandidate = (candidate, rawQuery) => {
  const queryNorm = normalizeSearchText(rawQuery);
  const queryTokens = queryNorm.split(" ").filter(Boolean);
  const nameNorm = normalizeSearchText(candidate.name);
  const fullNorm = normalizeSearchText(
    [candidate.name, candidate.city, candidate.state, candidate.country].filter(Boolean).join(" ")
  );

  const isExactName = nameNorm === queryNorm;
  const isCountryCodeExact =
    candidate.placeType === "country" &&
    ((queryNorm === candidate.countryCode.toLowerCase() && queryNorm.length === 2) ||
      (queryNorm === "usa" && candidate.countryCode === "US") ||
      (queryNorm === "uk" && candidate.countryCode === "GB"));
  const isPrefixName = !isExactName && nameNorm.startsWith(queryNorm);
  const isWordPrefix =
    !isExactName &&
    !isPrefixName &&
    nameNorm.split(" ").some((word) => word.startsWith(queryNorm));

  // Base hierarchy weight: major places (countries, states, cities, top boroughs) sit in
  // the same top band so Photon's own Wikipedia/Wikidata importance rank decides between
  // e.g. Berlin vs Bermuda, Paris vs Paraguay, Tokyo vs Tokelau, Chicago vs Chiba —
  // while still keeping major places clearly ahead of small towns, counties, and villages.
  const tierScore = {
    0: 100, // country
    1: 99, // state / province / territory
    2: 98, // city
    2.4: 97, // top-ranked major borough/district (e.g. Brooklyn, Manhattan, Queens)
    2.5: 90, // district-layer city
    3: 74, // town / municipality relation
    3.2: 68, // relation municipality
    3.5: 62, // point town
    3.8: 55, // ordinary suburb/neighborhood
    4: 52, // county
    4.2: 46,
    4.5: 42, // generic admin district
    5: 30, // village
  }[candidate.tier] ?? 50;

  let score = tierScore;

  // Preserve Photon's OpenSearch importance ordering within the major-place band
  score += Math.max(0, 32 - candidate.providerRank * 2.8);

  // Polygon relations with bounding extents are overwhelmingly real, notable places
  if (candidate.osmType === "R" && candidate.hasExtent) {
    score += 10;
  }

  // Exact match bonus — scaled by place tier so a tiny village named "Sea" or "Par"
  // does NOT beat Seattle or Paris on a 3-letter partial query, whereas an exact match
  // on a real country/state/city ("Australia", "Austin", "Portland", "Texas") gets a strong boost.
  const isMajorPlace = candidate.tier <= 2.5;
  if (isExactName || isCountryCodeExact) {
    if (isCountryCodeExact) {
      score += 46;
    } else if (isMajorPlace) {
      score += 36;
    } else if (candidate.tier <= 3.5) {
      // Towns: small exact boost if query is >= 4 chars (e.g. "Spring", "Bend"), minimal on 2-3 char prefixes ("Tok")
      score += queryNorm.length >= 5 ? 18 : 4;
    } else {
      // Villages / counties: only slight boost on longer full names
      score += queryNorm.length >= 6 ? 8 : -6;
    }
  } else if (isPrefixName) {
    score += isMajorPlace ? 22 : 8;
  } else if (isWordPrefix) {
    score += isMajorPlace ? 10 : 2;
  }

  // Multi-word queries (e.g. "Austin, TX" or "Portland, Oregon" or "London, ON"):
  // reward candidates whose name + state/country cover all tokens
  if (queryTokens.length > 1) {
    const firstTokenMatchesName = nameNorm.startsWith(queryTokens[0]);
    if (firstTokenMatchesName) score += 14;
    const allTokensInFull = queryTokens.every((tok) =>
      fullNorm.split(" ").some((w) => w.startsWith(tok))
    );
    if (allTokensInFull) score += 12;
  }

  return {
    score,
    isExactMatch: isExactName || isCountryCodeExact,
  };
};

const isAdministrativeSibling = (a, b) => {
  const primaryTypes = new Set(["city", "town", "state", "district"]);
  const secondaryTypes = new Set(["county", "district", "city", "town"]);
  return (
    (primaryTypes.has(a.placeType) && secondaryTypes.has(b.placeType)) ||
    (primaryTypes.has(b.placeType) && secondaryTypes.has(a.placeType))
  );
};

/**
 * Pure post-processing pipeline: filter, score, sort, and deduplicate raw candidates.
 * Exported for unit testing.
 */
export const processPlaceCandidates = (rawCandidates, rawQuery, limit = MAX_RETURNED_PLACES) => {
  if (!Array.isArray(rawCandidates) || rawCandidates.length === 0) return [];

  const scored = [];
  for (const candidate of rawCandidates) {
    if (!candidate) continue;
    if (!isRelevantToQuery(rawQuery, candidate)) continue;
    const { score, isExactMatch } = scoreCandidate(candidate, rawQuery);
    scored.push({ ...candidate, score, isExactMatch });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.tier !== b.tier) return a.tier - b.tier;
    return a.providerRank - b.providerRank;
  });

  // Deduplicate repeat entries (same OSM place, node+relation duplicates, or city + overlapping county/district)
  const kept = [];
  for (const candidate of scored) {
    const candName = normalizeSearchText(candidate.name);
    const candState = normalizeSearchText(candidate.state);
    const candCountry = normalizeSearchText(candidate.countryCode || candidate.country);

    const isDuplicate = kept.some((existing) => {
      const exName = normalizeSearchText(existing.name);
      const exState = normalizeSearchText(existing.state);
      const exCountry = normalizeSearchText(existing.countryCode || existing.country);

      if (candName !== exName || candCountry !== exCountry) return false;

      // Exact same country entry
      if (candidate.placeType === "country" && existing.placeType === "country") {
        return true;
      }

      // Same state/province entry
      if (candidate.placeType === "state" && existing.placeType === "state") {
        return true;
      }

      // Never merge a State with a City of the same name (e.g. New York City vs New York State)
      const isCityStatePair =
        (candidate.placeType === "state" && existing.placeType === "city") ||
        (candidate.placeType === "city" && existing.placeType === "state");
      if (isCityStatePair) {
        // Exception: city-states / autonomous cities where state === name and distance < 25km (e.g. Melilla, Van)
        const dist = distanceKm(candidate.lat, candidate.lng, existing.lat, existing.lng);
        const sameNameState =
          normalizeSearchText(candidate.state) === exName ||
          normalizeSearchText(existing.state) === candName;
        return sameNameState && dist < 25 && exName !== "new york";
      }

      const sameState = candState === exState || !candState || !exState;
      const distKm = distanceKm(candidate.lat, candidate.lng, existing.lat, existing.lng);

      // Exact same (name, state, country, placeType) -> always duplicate (e.g. OSM node + relation)
      if (sameState && candidate.placeType === existing.placeType && distKm < 50) {
        return true;
      }

      // Same (name, state, country) overlapping city + county/district/admin boundary within 65 km
      // (e.g. Los Angeles city + Los Angeles county, Paris city + Paris admin district, Parma city + Parma province)
      if (sameState && isAdministrativeSibling(candidate, existing) && distKm < 65) {
        return true;
      }

      // Same display label + sublabel within 20 km
      if (
        normalizeSearchText(candidate.label) === normalizeSearchText(existing.label) &&
        normalizeSearchText(candidate.sublabel) === normalizeSearchText(existing.sublabel) &&
        distKm < 20
      ) {
        return true;
      }

      return false;
    });

    if (isDuplicate) continue;
    kept.push(candidate);
    if (kept.length >= limit) break;
  }

  return kept.map((item) => ({
    id: item.id,
    label: item.label,
    sublabel: item.sublabel,
    placeType: item.placeType,
    placeTypeLabel: item.placeTypeLabel,
    tier: item.tier,
    isExactMatch: item.isExactMatch,
    lat: item.lat,
    lng: item.lng,
    boundingbox: item.boundingbox,
  }));
};

/**
 * Partition deduplicated place results into immediately-visible `primary` results
 * and expandable `overflow` results.
 *
 * When a query exact-matches a dominant macro place (e.g. "Australia", "California",
 * "Texas", "France"), obscure low-tier same-name villages/towns/counties are tucked
 * into `overflow` so users immediately get the intended place without clutter, while
 * still being able to expand if they really meant a smaller namesake.
 */
export const partitionPlaceResults = (
  places,
  { compactLimit = 3, expandedLimit = MAX_RETURNED_PLACES } = {}
) => {
  if (!Array.isArray(places) || places.length === 0) {
    return { primary: [], overflow: [] };
  }

  const capped = places.slice(0, expandedLimit);
  const top = capped[0];

  // Check if the query produced a dominant exact match on a country or state
  const hasDominantMacroExact =
    Boolean(top?.isExactMatch) && (top.placeType === "country" || top.placeType === "state");

  if (hasDominantMacroExact) {
    const primary = [];
    const overflow = [];

    for (const place of capped) {
      const isPrimaryMacro =
        place.tier <= 2 &&
        (place.isExactMatch ||
          (place.placeType === "state" && primary.length < Math.min(2, compactLimit)));
      if (isPrimaryMacro && primary.length < compactLimit) {
        primary.push(place);
      } else {
        overflow.push(place);
      }
    }

    return { primary, overflow };
  }

  // Exact match on a major city: keep any exact city/state peers (e.g. Portland OR & Portland ME,
  // New York City & New York State) up to compactLimit, tuck lesser villages/counties into overflow
  const hasDominantCityExact = Boolean(top?.isExactMatch) && top.placeType === "city";
  if (hasDominantCityExact) {
    const primary = [];
    const overflow = [];

    for (const place of capped) {
      if (primary.length === 0) {
        primary.push(place);
      } else if (
        primary.length < compactLimit &&
        place.tier <= 3 &&
        (place.isExactMatch || place.tier <= 2)
      ) {
        primary.push(place);
      } else {
        overflow.push(place);
      }
    }

    return { primary, overflow };
  }

  return {
    primary: capped.slice(0, compactLimit),
    overflow: capped.slice(compactLimit),
  };
};

const clampValue = (value, min, max) => Math.max(min, Math.min(max, value));

const normalizePadding = (padding) => ({
  top: Number(padding?.top) || 0,
  bottom: Number(padding?.bottom) || 0,
  left: Number(padding?.left) || 0,
  right: Number(padding?.right) || 0,
});

const DEFAULT_ZOOM_BY_TYPE = {
  country: 4.0,
  state: 5.8,
  county: 8.8,
  city: 10.8,
  town: 12.0,
  district: 12.2,
  village: 12.5,
};

/**
 * Compute a reliable `{ center, zoom }` camera target for a selected place.
 *
 * Avoids MapLibre `map.fitBounds` failure modes:
 * 1. Double-counting existing map padding (`cameraForBounds` returning undefined -> silent no-op).
 * 2. Globe projection `cameraForBoxAndBearing` failing on wide country bounds (e.g. Australia).
 * 3. Overseas territories & antimeridian-spanning OSM bounding boxes (Australia's Heard Island,
 *    France's Pacific territories, USA's Aleutians/Guam, New Zealand's antimeridian wrap, Tokyo's islands).
 * 4. `maxBounds` clamping conflicts near `-60°` south / `+82°` north.
 */
export const computePlaceCameraTarget = (
  place,
  {
    viewportWidth = 1024,
    viewportHeight = 768,
    padding = null,
    minZoom = 2,
    maxZoom = 12.5,
    isAddMode = false,
  } = {}
) => {
  if (!place || !Number.isFinite(place.lat) || !Number.isFinite(place.lng)) {
    return null;
  }

  const clampedLng = clampValue(place.lng, LAND_MIN_LNG, LAND_MAX_LNG);
  const clampedLat = clampValue(place.lat, LAND_MIN_LAT, LAND_MAX_LAT);
  const fallbackZoom = clampValue(
    isAddMode
      ? Math.max(DEFAULT_ZOOM_BY_TYPE[place.placeType] ?? 11.5, place.placeType === "country" ? 4.2 : place.placeType === "state" ? 6.2 : 13)
      : (DEFAULT_ZOOM_BY_TYPE[place.placeType] ?? 11.2),
    minZoom,
    maxZoom
  );

  const bbox = place.boundingbox;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) {
    return { center: [clampedLng, clampedLat], zoom: fallbackZoom };
  }

  const [rawSouth, rawNorth, rawWest, rawEast] = bbox;
  const south = Math.min(rawSouth, rawNorth);
  const north = Math.max(rawSouth, rawNorth);
  const west = rawWest;
  const east = rawEast;
  const latSpan = Math.abs(north - south);
  const lngSpan = Math.abs(east - west);

  // Require meaningful span and reject antimeridian/overseas-territory distorted bounds
  // (e.g. Australia 96° wide due to Heard/Norfolk Islands, France 350° wide, USA 360° wide,
  // New Zealand 358° wide, Tokyo 18° wide due to Ogasawara Islands).
  const hasMeaningfulSpan = latSpan > 0.002 || lngSpan > 0.002;
  const crossesAntimeridianOrHuge = east < west || lngSpan > 70 || latSpan > 50;

  if (!hasMeaningfulSpan || crossesAntimeridianOrHuge) {
    return { center: [clampedLng, clampedLat], zoom: fallbackZoom };
  }

  // Check whether the bbox midpoint is reasonably close to the place's centroid (rejects remote island pull)
  const midLng = (west + east) / 2;
  const midLat = (south + north) / 2;
  const lngDrift = lngSpan > 1 ? Math.abs(midLng - clampedLng) / lngSpan : 0;
  const latDrift = latSpan > 1 ? Math.abs(midLat - clampedLat) / latSpan : 0;
  if (lngDrift > 0.22 || latDrift > 0.22) {
    return { center: [clampedLng, clampedLat], zoom: fallbackZoom };
  }

  const pad = normalizePadding(padding);
  const margin = 28;
  const usableWidth = Math.max(160, viewportWidth - pad.left - pad.right - margin * 2);
  const usableHeight = Math.max(160, viewportHeight - pad.top - pad.bottom - margin * 2);

  const clampedWest = clampValue(west, LAND_MIN_LNG, LAND_MAX_LNG);
  const clampedEast = clampValue(east, LAND_MIN_LNG, LAND_MAX_LNG);
  const clampedSouth = clampValue(south, LAND_MIN_LAT, LAND_MAX_LAT);
  const clampedNorth = clampValue(north, LAND_MIN_LAT, LAND_MAX_LAT);

  const nw = projectToWorldPx(clampedWest, clampedNorth, 1);
  const se = projectToWorldPx(clampedEast, clampedSouth, 1);
  const spanX = Math.abs(se.wx - nw.wx);
  const spanY = Math.abs(se.wy - nw.wy);

  if (spanX < 1e-7 && spanY < 1e-7) {
    return { center: [clampedLng, clampedLat], zoom: fallbackZoom };
  }

  const zx = spanX > 1e-7 ? Math.log2(usableWidth / (512 * spanX)) : maxZoom;
  const zy = spanY > 1e-7 ? Math.log2(usableHeight / (512 * spanY)) : maxZoom;
  const zoom = clampValue(Math.min(zx, zy), minZoom, maxZoom);
  const [centerLng, centerLat] = unprojectFromWorldPx(
    (nw.wx + se.wx) / 2,
    (nw.wy + se.wy) / 2,
    1
  );

  return {
    center: [
      clampValue(centerLng, LAND_MIN_LNG, LAND_MAX_LNG),
      clampValue(centerLat, LAND_MIN_LAT, LAND_MAX_LAT),
    ],
    zoom,
  };
};

const getCacheKey = (query) => normalizeSearchText(query);

export const getCachedPlaces = (query) => {
  const key = getCacheKey(query);
  if (key.length < 2) return null;
  const entry = queryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
    queryCache.delete(key);
    return null;
  }
  return entry.results;
};

const setCachedPlaces = (query, results) => {
  const key = getCacheKey(query);
  if (key.length < 2) return;
  if (queryCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = queryCache.keys().next().value;
    if (oldestKey !== undefined) queryCache.delete(oldestKey);
  }
  queryCache.set(key, { timestamp: Date.now(), results });
};

const fetchWithTimeout = async (url, { signal, timeoutMs = ENDPOINT_TIMEOUT_MS, headers } = {}) => {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    signal.addEventListener("abort", onParentAbort, { once: true });
  }

  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers,
    });
    return response;
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error("Geocoder request timed out");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timerId);
    signal?.removeEventListener("abort", onParentAbort);
  }
};

const queryPhotonEndpoint = async (baseUrl, trimmedQuery, signal) => {
  const params = new URLSearchParams({
    q: trimmedQuery,
    lang: "en",
    limit: String(PHOTON_FETCH_LIMIT),
  });
  for (const layer of PHOTON_LAYERS) {
    params.append("layer", layer);
  }

  const response = await fetchWithTimeout(`${baseUrl}?${params.toString()}`, {
    signal,
    timeoutMs: ENDPOINT_TIMEOUT_MS,
  });
  if (!response.ok) {
    throw new Error(`Photon search failed (${response.status})`);
  }

  const data = await response.json();
  const features = Array.isArray(data?.features) ? data.features : [];
  return features.map((feature, idx) => parsePhotonFeature(feature, idx)).filter(Boolean);
};

const queryNominatimFallback = async (trimmedQuery, signal) => {
  const params = new URLSearchParams({
    format: "jsonv2",
    q: trimmedQuery,
    limit: "10",
    addressdetails: "1",
    dedupe: "1",
    layer: "address",
    featureType: "settlement",
  });

  const response = await fetchWithTimeout(
    `https://nominatim.openstreetmap.org/search?${params.toString()}`,
    {
      signal,
      timeoutMs: ENDPOINT_TIMEOUT_MS,
      headers: {
        "Accept-Language": "en",
      },
    }
  );
  if (!response.ok) {
    throw new Error(`Nominatim search failed (${response.status})`);
  }

  const data = await response.json();
  if (!Array.isArray(data)) return [];
  return data.map((item, idx) => parseNominatimItem(item, idx)).filter(Boolean);
};

/**
 * Search for cities, towns, states, regions, and countries using Photon autocomplete
 * with endpoint failover, caching, deduplication, and relevance ranking.
 */
export const searchPlaces = async (query, signal) => {
  const trimmed = (query || "").trim();
  if (trimmed.length < 2) return [];

  const cached = getCachedPlaces(trimmed);
  if (cached) return cached;

  const now = Date.now();
  const endpoints = getConfiguredPhotonEndpoints();

  // Try healthy Photon endpoints first; fall back to recently-failed endpoints only if none are healthy
  const healthy = [];
  const cooledDown = [];
  for (const url of endpoints) {
    const failedAt = endpointFailureTimestamps.get(url);
    if (failedAt && now - failedAt < ENDPOINT_COOLDOWN_MS) {
      cooledDown.push(url);
    } else {
      healthy.push(url);
    }
  }

  const orderedEndpoints = [...healthy, ...cooledDown];
  let lastError = null;

  for (const endpoint of orderedEndpoints) {
    if (signal?.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    try {
      const rawCandidates = await queryPhotonEndpoint(endpoint, trimmed, signal);
      endpointFailureTimestamps.delete(endpoint);
      const processed = processPlaceCandidates(rawCandidates, trimmed, MAX_RETURNED_PLACES);
      setCachedPlaces(trimmed, processed);
      return processed;
    } catch (err) {
      if (err?.name === "AbortError" || signal?.aborted) {
        throw err;
      }
      endpointFailureTimestamps.set(endpoint, Date.now());
      lastError = err;
    }
  }

  // Last-resort fallback to Nominatim if all Photon instances are unreachable
  try {
    const rawCandidates = await queryNominatimFallback(trimmed, signal);
    const processed = processPlaceCandidates(rawCandidates, trimmed, MAX_RETURNED_PLACES);
    setCachedPlaces(trimmed, processed);
    return processed;
  } catch (err) {
    if (err?.name === "AbortError" || signal?.aborted) {
      throw err;
    }
    throw lastError || err;
  }
};
