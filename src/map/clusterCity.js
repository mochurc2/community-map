const DEG_TO_RAD = Math.PI / 180;
const KM_PER_DEG_LAT = 111.32;
const DISTINCT_CITY_MIN_DIST_KM = 45;
const METRO_PAIR_MAX_DIST_KM = 60;
const METRO_SPREAD_MAX_DIST_KM = 85;
const MAX_COMBINED_CITY_LABEL_LEN = 34;

const IGNORED_LOCATION_VALUES = new Set(["unknown", "n/a", "na", "none", "null", "undefined"]);

const sanitizeLocationPart = (value) => {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().replace(/\s+/g, " ");
  if (!cleaned) return "";
  if (IGNORED_LOCATION_VALUES.has(cleaned.toLowerCase())) return "";
  return cleaned;
};

const approxDistanceKm = (lat1, lng1, lat2, lng2) => {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return Infinity;
  }
  const midLatRad = ((lat1 + lat2) / 2) * DEG_TO_RAD;
  const dLatKm = (lat2 - lat1) * KM_PER_DEG_LAT;
  const dLngKm = (lng2 - lng1) * KM_PER_DEG_LAT * Math.cos(midLatRad);
  return Math.hypot(dLatKm, dLngKm);
};

const pickBestDisplayVariant = (variants) => {
  let bestLabel = "";
  let bestCount = -1;
  let bestHasUpper = false;

  variants.forEach((count, label) => {
    const hasUpper = label !== label.toLowerCase();
    if (
      count > bestCount ||
      (count === bestCount && hasUpper !== bestHasUpper && hasUpper) ||
      (count === bestCount && hasUpper === bestHasUpper && (bestLabel === "" || label < bestLabel))
    ) {
      bestLabel = label;
      bestCount = count;
      bestHasUpper = hasUpper;
    }
  });

  return bestLabel;
};

const collectLocationGroups = (pins, getField, refLngLat) => {
  const groups = new Map();
  let totalWithField = 0;

  for (let i = 0; i < pins.length; i += 1) {
    const pin = pins[i];
    if (!pin) continue;
    const raw = sanitizeLocationPart(getField(pin));
    if (!raw) continue;

    totalWithField += 1;
    const key = raw.toLowerCase();
    let entry = groups.get(key);
    if (!entry) {
      entry = {
        key,
        count: 0,
        latSum: 0,
        lngSum: 0,
        coordCount: 0,
        variants: new Map(),
      };
      groups.set(key, entry);
    }
    entry.count += 1;
    entry.variants.set(raw, (entry.variants.get(raw) || 0) + 1);
    if (typeof pin.lat === "number" && typeof pin.lng === "number" && Number.isFinite(pin.lat) && Number.isFinite(pin.lng)) {
      entry.latSum += pin.lat;
      entry.lngSum += pin.lng;
      entry.coordCount += 1;
    }
  }

  const refLng = Array.isArray(refLngLat) ? refLngLat[0] : NaN;
  const refLat = Array.isArray(refLngLat) ? refLngLat[1] : NaN;

  const ranked = [];
  groups.forEach((entry) => {
    const lat = entry.coordCount > 0 ? entry.latSum / entry.coordCount : NaN;
    const lng = entry.coordCount > 0 ? entry.lngSum / entry.coordCount : NaN;
    const distToRefKm = approxDistanceKm(lat, lng, refLat, refLng);
    ranked.push({
      key: entry.key,
      name: pickBestDisplayVariant(entry.variants),
      count: entry.count,
      lat,
      lng,
      distToRefKm,
    });
  });

  ranked.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const aDistFinite = Number.isFinite(a.distToRefKm);
    const bDistFinite = Number.isFinite(b.distToRefKm);
    if (aDistFinite && bDistFinite && Math.abs(a.distToRefKm - b.distToRefKm) > 1e-6) {
      return a.distToRefKm - b.distToRefKm;
    }
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return 0;
  });

  return { ranked, totalWithField };
};

/**
 * Determine a clean, accurate, deterministic city/area label representing a cluster.
 *
 * Uses the cluster's member pin metadata (`city`, falling back to `state_province`
 * and `country`) along with pin shares and inter-city geographic distance so:
 * - Single-city or strongly dominated clusters show the city name ("New York", "London")
 * - Nearby suburbs or primary-anchored clusters show "<City> area"
 * - Balanced two-city clusters show "<City A> & <City B>"
 * - Balanced multi-city clusters show "<City A>, <City B> & more" (falling back to "<City A> area")
 *
 * @param {Object} cluster - Cluster object with `pins`, `denseLngLat`, `anchorLngLat`
 * @returns {{ title: string | null, subtitle: string, text: string }}
 */
export const resolveClusterCityLabel = (cluster) => {
  const pins = Array.isArray(cluster?.pins) ? cluster.pins : [];
  const totalPins = pins.length;
  const subtitle = totalPins === 1 ? "1 pin" : `${totalPins} pins`;

  if (totalPins === 0) {
    return { title: null, subtitle, text: subtitle };
  }

  const refLngLat = cluster?.denseLngLat || cluster?.anchorLngLat || null;
  const { ranked: cities, totalWithField: totalWithCity } = collectLocationGroups(
    pins,
    (pin) => pin.city,
    refLngLat
  );

  let title = null;

  if (cities.length === 1) {
    title = cities[0].name;
  } else if (cities.length >= 2) {
    const primary = cities[0];
    const secondary = cities[1];
    const primaryShare = primary.count / totalWithCity;
    const secondaryShare = secondary.count / totalWithCity;
    const topTwoShare = (primary.count + secondary.count) / totalWithCity;
    const pairDistKm = approxDistanceKm(
      primary.lat,
      primary.lng,
      secondary.lat,
      secondary.lng
    );

    if (primaryShare >= 0.7) {
      title = primary.name;
    } else if (
      pairDistKm >= DISTINCT_CITY_MIN_DIST_KM &&
      secondaryShare >= 0.25 &&
      (cities.length === 2 || topTwoShare >= 0.8)
    ) {
      const combined = `${primary.name} & ${secondary.name}`;
      title =
        combined.length <= MAX_COMBINED_CITY_LABEL_LEN
          ? combined
          : `${primary.name} area`;
    } else if (primaryShare >= 0.45 || primary.count >= secondary.count * 1.8) {
      title = `${primary.name} area`;
    } else {
      const topCheck = cities.slice(1, Math.min(cities.length, 4));
      const allNearby =
        pairDistKm < METRO_PAIR_MAX_DIST_KM &&
        topCheck.every(
          (city) =>
            approxDistanceKm(primary.lat, primary.lng, city.lat, city.lng) <
            METRO_SPREAD_MAX_DIST_KM
        );

      if (allNearby) {
        title = `${primary.name} area`;
      } else {
        const combined = `${primary.name}, ${secondary.name} & more`;
        title =
          combined.length <= MAX_COMBINED_CITY_LABEL_LEN
            ? combined
            : `${primary.name} area`;
      }
    }
  } else {
    // Fallback when no pins in the cluster have a city field.
    const { ranked: states } = collectLocationGroups(
      pins,
      (pin) => pin.state_province,
      refLngLat
    );
    if (states.length > 0) {
      title = states[0].name;
    } else {
      const { ranked: countries } = collectLocationGroups(
        pins,
        (pin) => pin.country || pin.country_code,
        refLngLat
      );
      if (countries.length > 0) {
        title = countries[0].name;
      } else if (pins.every((pin) => pin?.__kind === "pending")) {
        title = "Pending pins";
      }
    }
  }

  return {
    title,
    subtitle,
    text: title ? `${title}\n${subtitle}` : subtitle,
  };
};
