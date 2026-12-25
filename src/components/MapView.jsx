import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

import { getGenderAbbreviation } from "./pinUtils";
import { useTheme } from "../context";
import {
  PIN_DIAMETER,
  PIN_RADIUS,
  GLOBE_CLUSTER_MAX_ZOOM,
  GLOBE_SPHERE_MAX_ZOOM,
} from "../mapConstants";
import {
  quantizeZoom,
  buildDeterministicClusters,
  projectToWorldPx,
  unprojectFromWorldPx,
} from "../map/clustering";
import { layoutClustersOnHexLattice } from "../map/honeycombLayout";
import { computeDeclutteredLabels } from "../map/labelDeclutter";
import { PinSnapTracker } from "../map/pinAnimator";
import {
  createOffsetTransform,
  transformNodeOffset,
  shortestBearingDelta,
} from "../map/screenOffset";

const DEFAULT_EMOJI = "🙂";
const PENDING_REVIEW_EMOJI = "❗";
const FEET_TO_METERS = 0.3048;
const PENDING_RADIUS_FEET = 1500;
const EARTH_RADIUS_METERS = 6378137;
const CIRCLE_STEPS = 90;
const MAP_CLICK_TARGET_ZOOM = 15.5;
const CITY_OVERVIEW_ZOOM = 10.5;
const CLUSTER_FIT_MARGIN_DESKTOP_PX = 36;
const CLUSTER_FIT_MARGIN_MOBILE_PX = 24;
const PIN_VISIBLE_EDGE_MARGIN_PX = 56;
const PIN_NEAR_VIEWPORT_PAD_PX = 120;
const ZERO_PADDING = { top: 0, bottom: 0, left: 0, right: 0 };
const DEFAULT_FALLBACK_CENTER = [12, 23];
const DEFAULT_FALLBACK_ZOOM = 3.3;
const MIN_MAP_ZOOM = 2;
const MAX_MAP_ZOOM = 17;
const MAX_BASEMAP_SOURCE_ZOOM = 14;
const MAX_TILE_CACHE_ZOOM_LEVELS = 8;
const WINDOW_REFRESH_SHIFT_PX = 260;
const WINDOW_REFRESH_BEARING_DEG = 18;
const VIEWPORT_MOUNT_PAD_PX = 360;
const DRAG_THRESHOLD_PX = 5;
const HOVER_LABEL_GAP_PX = 6;
const HOVER_LABEL_EDGE_MARGIN_PX = 10;
const MID_ZOOM_RECOMPUTE_DELTA = 1.45;
const LAYOUT_ZOOM_SETTLE_DELTA = 0.015;
const GLOBE_COS_LAT_MIN = 0.35;
const GLOBE_MID_PAN_COS_DELTA = 0.08;
const GLOBE_SETTLE_COS_DELTA = 0.03;

const getClampedCosLat = (lat) =>
  Math.max(GLOBE_COS_LAT_MIN, Math.cos(toRadians(Number.isFinite(lat) ? lat : 0)));

const sameNodeKeyList = (a, b) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].key !== b[i].key) return false;
  }
  return true;
};

const sameLabelList = (a, b) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].key !== b[i].key ||
      a[i].side !== b[i].side ||
      a[i].offsetX !== b[i].offsetX ||
      a[i].offsetY !== b[i].offsetY
    ) {
      return false;
    }
  }
  return true;
};

const LAND_BOUNDS_COORDS = [
  [-178, -60],
  [178, 82],
];
const LAND_BOUNDS = new maplibregl.LngLatBounds(
  LAND_BOUNDS_COORDS[0],
  LAND_BOUNDS_COORDS[1]
);

const buildDefaultCameraState = () => ({
  center: [...DEFAULT_FALLBACK_CENTER],
  zoom: DEFAULT_FALLBACK_ZOOM,
  bearing: 0,
  padding: null,
});

const RECENT_APPROVAL_WINDOW_MS = 12 * 60 * 60 * 1000;
const BOUNCE_INTERVAL_MS = 20000;
const BOUNCE_DURATION_MS = 900;

const easeInOut = (t) => (t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t);

const smoothDuration = (currentZoom, targetZoom) => {
  const delta = Math.abs((targetZoom || 0) - (currentZoom || 0));
  const base = 420;
  const perStep = 160;
  return Math.min(1200, base + delta * perStep);
};

const MAP_PALETTES = {
  light: {
    background: "#f6f4ef",
    earth: "#f1efea",
    land: "#ece9e2",
    urban: "#e8e4dd",
    farmland: "#e6eadb",
    scrub: "#dfe6d6",
    glacier: "#f7f7f5",
    beach: "#e9e3d5",
    park: "#cddbcf",
    parkDeep: "#c4d1c5",
    pier: "#dedad2",
    pedestrian: "#eae6df",
    runway: "#e5e3dd",
    airport: "#e5e3dd",
    industrial: "#d6dcdf",
    water: "#b6c8d9",
    waterLine: "#9fb5c8",
    building: "#d8d3c9",
    roadMain: "#fdfbf8",
    roadMinor: "#f3f0ea",
    roadCasing: "#d5cfc6",
    rail: "#a1a8b3",
    boundary: "#c6c0b5",
    boundaryBold: "#b8b1a3",
    labelPrimary: "#4b5563",
    labelSecondary: "#606776",
    labelHalo: "#f6f4ef",
    poi: "#4f6277",
    waterLabel: "#4f657a",
    overlayRadiusFill: "rgba(92, 115, 141, 0.18)",
    overlayRadiusStroke: "#74859d",
    overlayPendingStroke: "#4a5f82",
    pendingCircle: "#ffffff",
  },
  dark: {
    background: "#0d111c",
    earth: "#0f1624",
    land: "#111b2a",
    urban: "#0f1c2d",
    farmland: "#1a2531",
    scrub: "#1c2c35",
    glacier: "#1a2433",
    beach: "#1b2531",
    park: "#1b2f2f",
    parkDeep: "#18302e",
    pier: "#1a1f2b",
    pedestrian: "#172233",
    runway: "#1b2433",
    airport: "#1c2739",
    industrial: "#1d2738",
    water: "#1f3046",
    waterLine: "#2a4160",
    building: "#1d2735",
    roadMain: "#1c2435",
    roadMinor: "#141b29",
    roadCasing: "#2a3547",
    rail: "#334155",
    boundary: "#1f2a3d",
    boundaryBold: "#28354d",
    labelPrimary: "#cbd5e1",
    labelSecondary: "#9fb1c8",
    labelHalo: "#0d111c",
    poi: "#cbd5e1",
    waterLabel: "#9fb3cc",
    overlayRadiusFill: "rgba(124, 157, 255, 0.18)",
    overlayRadiusStroke: "#6e8ac7",
    overlayPendingStroke: "#7aa0ff",
    pendingCircle: "#161f2f",
  },
};

const applyMutedBasemapPalette = (style, palette = MAP_PALETTES.light) => {
  if (!style?.layers) return style;

  const layers = style.layers.map((layer) => {
    const next = { ...layer };
    if (layer.paint) {
      next.paint = { ...layer.paint };
    } else {
      delete next.paint;
    }
    if (layer.layout) {
      next.layout = { ...layer.layout };
    } else {
      delete next.layout;
    }
    return next;
  });

  const setPaint = (id, paintUpdates) => {
    const layer = layers.find((candidate) => candidate.id === id);
    if (!layer) return;
    layer.paint = { ...(layer.paint || {}), ...paintUpdates };
  };

  const setTextColors = (id, textColor, haloColor = palette.labelHalo) => {
    const layer = layers.find((candidate) => candidate.id === id);
    if (!layer) return;
    layer.paint = {
      ...(layer.paint || {}),
      ...(textColor ? { "text-color": textColor } : {}),
      ...(haloColor ? { "text-halo-color": haloColor } : {}),
    };
  };

  setPaint("background", { "background-color": palette.background });
  setPaint("earth", { "fill-color": palette.earth });

  const landcoverOpacity =
    layers.find((layer) => layer.id === "landcover")?.paint?.["fill-opacity"] ||
    ["interpolate", ["linear"], ["zoom"], 5, 1, 7, 0];
  setPaint("landcover", {
    "fill-color": [
      "match",
      ["get", "kind"],
      "grassland",
      palette.park,
      "barren",
      palette.beach,
      "urban_area",
      palette.urban,
      "farmland",
      palette.farmland,
      "glacier",
      palette.glacier,
      "scrub",
      palette.scrub,
      palette.land,
    ],
    "fill-opacity": landcoverOpacity,
  });

  setPaint("landuse_park", { "fill-color": palette.park });
  setPaint("landuse_urban_green", { "fill-color": palette.park });
  setPaint("landuse_hospital", { "fill-color": palette.urban });
  setPaint("landuse_industrial", { "fill-color": palette.industrial });
  setPaint("landuse_school", { "fill-color": palette.urban });
  setPaint("landuse_beach", { "fill-color": palette.beach });
  setPaint("landuse_zoo", { "fill-color": palette.parkDeep });
  setPaint("landuse_aerodrome", { "fill-color": palette.airport || palette.runway });
  setPaint("landuse_runway", { "fill-color": palette.airport || palette.runway });
  setPaint("landuse_pedestrian", { "fill-color": palette.pedestrian });
  setPaint("landuse_pier", { "fill-color": palette.pier });

  setPaint("water", { "fill-color": palette.water });
  setPaint("water_stream", { "line-color": palette.waterLine });
  setPaint("water_river", { "line-color": palette.waterLine });

  setPaint("roads_runway", { "line-color": palette.runway });
  setPaint("roads_taxiway", { "line-color": palette.runway });
  setPaint("roads_rail", { "line-color": palette.rail });

  layers.forEach((layer) => {
    if (!layer.id.startsWith("roads_") || layer.type !== "line") return;
    if (layer.id.includes("rail") || layer.id.includes("runway") || layer.id.includes("taxiway")) return;

    if (layer.id.includes("casing")) {
      layer.paint = { ...(layer.paint || {}), "line-color": palette.roadCasing };
      return;
    }

    const isMajor =
      layer.id.includes("highway") ||
      layer.id.includes("major") ||
      layer.id.includes("link") ||
      layer.id.includes("bridge");
    layer.paint = { ...(layer.paint || {}), "line-color": isMajor ? palette.roadMain : palette.roadMinor };
  });

  setPaint("buildings", { "fill-color": palette.building, "fill-opacity": 0.55 });

  setPaint("boundaries", { "line-color": palette.boundary });
  setPaint("boundaries_country", { "line-color": palette.boundaryBold });

  setTextColors("address_label", palette.labelSecondary);
  setTextColors("water_waterway_label", palette.waterLabel);
  setTextColors("places_subplace", palette.labelSecondary);
  setTextColors("places_region", palette.labelSecondary);
  setTextColors("places_locality", palette.labelPrimary);
  setTextColors("places_country", palette.labelSecondary);

  const hiddenLayers = new Set([
    "address_label",
    "water_waterway_label",
    "places_subplace",
    "places_region",
  ]);
  layers.forEach((layer) => {
    if (hiddenLayers.has(layer.id)) {
      layer.layout = { ...(layer.layout || {}), visibility: "none" };
    }
    if (layer.id === "places_locality") {
      layer.minzoom = 4.5;
      const nextLayout = { ...(layer.layout || {}), "icon-image": "" };
      if ("minzoom" in nextLayout) delete nextLayout.minzoom;
      layer.layout = nextLayout;
    }
  });

  layers.forEach((layer) => {
    if (layer.type !== "symbol") return;
    const keep =
      layer.id === "places_locality" ||
      layer.id === "places_country" ||
      (typeof layer.id === "string" && layer.id.includes("road"));
    if (!keep) {
      layer.layout = { ...(layer.layout || {}), visibility: "none" };
    }
  });

  const nextStyle = { ...style, layers };
  if (style?.sources) {
    const nextSources = {};
    Object.entries(style.sources).forEach(([sourceId, source]) => {
      if (!source || typeof source !== "object") {
        nextSources[sourceId] = source;
        return;
      }
      if (source.type !== "vector") {
        nextSources[sourceId] = { ...source };
        return;
      }
      const existingMax = typeof source.maxzoom === "number" ? source.maxzoom : MAX_BASEMAP_SOURCE_ZOOM;
      nextSources[sourceId] = {
        ...source,
        maxzoom: Math.min(existingMax, MAX_BASEMAP_SOURCE_ZOOM),
      };
    });
    nextStyle.sources = nextSources;
  }
  return nextStyle;
};

const toRadians = (degrees) => (degrees * Math.PI) / 180;
const toDegrees = (radians) => (radians * 180) / Math.PI;
const clampValue = (value, min, max) => Math.max(min, Math.min(max, value));
const clamp01 = (value) => clampValue(value, 0, 1);

const lngLatToUnitVector = ({ lng, lat }) => {
  const phi = toRadians(lat);
  const lambda = toRadians(lng);
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), cosPhi * Math.sin(lambda), Math.sin(phi)];
};

const getGlobeHorizonMetrics = (map) => {
  const center = map.getCenter();
  const zoom = map.getZoom();
  const centerVec = lngLatToUnitVector({ lng: center.lng, lat: center.lat });
  const worldSize = 512 * Math.pow(2, zoom);
  const cosCenterLat = Math.max(0.25, Math.cos(toRadians(center.lat)));
  const globeRadiusPx = worldSize / (2 * Math.PI * cosCenterLat);
  const containerH = map.getContainer?.()?.clientHeight || 800;
  const camDist = map.transform?.cameraToCenterDistance || containerH * 1.5;
  const horizonDot = clampValue(globeRadiusPx / (globeRadiusPx + camDist), 0.14, 0.82);
  const globeCenterPx = map.project([center.lng, center.lat]);
  const globeScreenRadius =
    (camDist * globeRadiusPx) /
    Math.sqrt(Math.max(1, camDist * (camDist + 2 * globeRadiusPx)));
  return {
    centerVec,
    effectiveHorizon: Math.min(0.92, horizonDot + 0.055),
    fadeBand: 0.18,
    isLowZoomGlobe: zoom < GLOBE_SPHERE_MAX_ZOOM,
    globeCenterPx,
    globeScreenRadius,
    globeRadiusPx,
    camDist,
  };
};

const computeGlobeLimb = (metrics, lng, lat) => {
  const pointVec = lngLatToUnitVector({ lng, lat });
  const dot =
    metrics.centerVec[0] * pointVec[0] +
    metrics.centerVec[1] * pointVec[1] +
    metrics.centerVec[2] * pointVec[2];
  if (dot <= metrics.effectiveHorizon) {
    return { visible: false, alpha: 0, limbScale: 0.58 };
  }
  const fadeT = clamp01((dot - metrics.effectiveHorizon) / metrics.fadeBand);
  const alpha = fadeT * (2 - fadeT);
  if (!metrics.isLowZoomGlobe) {
    return { visible: true, alpha, limbScale: 1 };
  }
  const persp =
    metrics.camDist / (metrics.camDist + (1 - dot) * metrics.globeRadiusPx);
  const limbScale = clampValue(dot * persp, 0.58, 1);
  return { visible: true, alpha, limbScale };
};

const clampLngLatToBounds = (lng, lat, bounds = LAND_BOUNDS_COORDS) => ({
  lng: clampValue(lng, bounds?.[0]?.[0] ?? -180, bounds?.[1]?.[0] ?? 180),
  lat: clampValue(lat, bounds?.[0]?.[1] ?? -90, bounds?.[1]?.[1] ?? 90),
});

const hasBoundsSpan = (bounds) =>
  Boolean(
    bounds &&
      Array.isArray(bounds) &&
      bounds.length === 2 &&
      (Math.abs(bounds[1][0] - bounds[0][0]) > 1e-4 ||
        Math.abs(bounds[1][1] - bounds[0][1]) > 1e-4)
  );

/**
 * Compute exact Web Mercator fit camera for bounds inside the container minus targetPadding
 * (immune to MapLibre's cameraForBounds double-counting of map.getPadding()).
 */
const fitBoundsMercator = (map, bounds, targetPadding, { margin = 32, maxZoom = MAX_MAP_ZOOM, fallbackCenter = null } = {}) => {
  const mapMaxZoom = map?.getMaxZoom?.() || MAX_MAP_ZOOM;
  const effectiveMaxZoom = Math.min(mapMaxZoom, maxZoom);
  if (!hasBoundsSpan(bounds)) {
    return {
      center: fallbackCenter,
      zoom: effectiveMaxZoom,
    };
  }

  const [[minLng, minLat], [maxLng, maxLat]] = bounds;
  // Guard antimeridian-spanning bounds.
  if (Math.abs(maxLng - minLng) > 180) {
    return {
      center: fallbackCenter,
      zoom: Math.min(effectiveMaxZoom, 10.5),
    };
  }

  const container = map?.getContainer?.();
  const width = container?.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1024);
  const height = container?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 768);
  const pad = normalizePadding(targetPadding);
  const usableWidth = Math.max(140, width - pad.left - pad.right - margin * 2);
  const usableHeight = Math.max(140, height - pad.top - pad.bottom - margin * 2);

  const nw = projectToWorldPx(minLng, maxLat, 1);
  const se = projectToWorldPx(maxLng, minLat, 1);
  const spanX = Math.abs(se.wx - nw.wx);
  const spanY = Math.abs(se.wy - nw.wy);

  if (spanX < 1e-7 && spanY < 1e-7) {
    return {
      center: fallbackCenter || [minLng, minLat],
      zoom: effectiveMaxZoom,
    };
  }

  const zx = spanX > 1e-7 ? Math.log2(usableWidth / (512 * spanX)) : effectiveMaxZoom;
  const zy = spanY > 1e-7 ? Math.log2(usableHeight / (512 * spanY)) : effectiveMaxZoom;
  const fitZoom = clampValue(Math.min(zx, zy), MIN_MAP_ZOOM, effectiveMaxZoom);
  const center = unprojectFromWorldPx((nw.wx + se.wx) / 2, (nw.wy + se.wy) / 2, 1);

  return { center, zoom: fitZoom };
};

const isPointInViewport = (map, lngLat, padPx = PIN_NEAR_VIEWPORT_PAD_PX) => {
  const container = map?.getContainer?.();
  const width = container?.clientWidth || 0;
  const height = container?.clientHeight || 0;
  if (width < 20 || height < 20) return false;

  const pt = map.project(lngLat);
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;

  return (
    pt.x >= -padPx &&
    pt.x <= width + padPx &&
    pt.y >= -padPx &&
    pt.y <= height + padPx
  );
};

const isPointComfortablyVisible = (map, lngLat, targetPadding, margin = PIN_VISIBLE_EDGE_MARGIN_PX) => {
  const container = map?.getContainer?.();
  const width = container?.clientWidth || 0;
  const height = container?.clientHeight || 0;
  if (width < 20 || height < 20) return false;

  const pt = map.project(lngLat);
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;

  const pad = normalizePadding(targetPadding);
  const left = pad.left + margin;
  const right = width - pad.right - margin;
  const top = pad.top + margin;
  const bottom = height - pad.bottom - margin;

  if (right <= left || bottom <= top) return false;
  return pt.x >= left && pt.x <= right && pt.y >= top && pt.y <= bottom;
};

const normalizePadding = (padding) => {
  const source = padding || {};
  return {
    top: Number(source.top) || 0,
    bottom: Number(source.bottom) || 0,
    left: Number(source.left) || 0,
    right: Number(source.right) || 0,
  };
};

const paddingEquals = (a, b, epsilon = 0.25) => {
  const padA = normalizePadding(a);
  const padB = normalizePadding(b);
  return (
    Math.abs(padA.top - padB.top) <= epsilon &&
    Math.abs(padA.bottom - padB.bottom) <= epsilon &&
    Math.abs(padA.left - padB.left) <= epsilon &&
    Math.abs(padA.right - padB.right) <= epsilon
  );
};

const cameraMatches = (map, destination, zoom, padding, bearing) => {
  if (!map || !destination) return false;
  const currentCenter = map.getCenter();
  const currentZoom = map.getZoom();
  const currentPadding = map.getPadding ? map.getPadding() : null;
  const currentBearing = typeof map.getBearing === "function" ? map.getBearing() : 0;
  const epsilonCenter = 1e-6;
  const epsilonZoom = 0.01;
  const bearingMatches =
    typeof bearing !== "number" || shortestBearingDelta(currentBearing, bearing) <= 0.1;
  return (
    Math.abs(currentCenter.lng - destination[0]) <= epsilonCenter &&
    Math.abs(currentCenter.lat - destination[1]) <= epsilonCenter &&
    Math.abs(currentZoom - zoom) <= epsilonZoom &&
    bearingMatches &&
    paddingEquals(currentPadding, padding)
  );
};

const styleCache = new Map();

const buildCircleFeatureCollection = (center, radiusFeet) => {
  if (!center) return { type: "FeatureCollection", features: [] };

  const radiusMeters = radiusFeet * FEET_TO_METERS;
  const angularDistance = radiusMeters / EARTH_RADIUS_METERS;
  const centerLat = toRadians(center.lat);
  const centerLng = toRadians(center.lng);

  const coordinates = [];
  for (let step = 0; step <= CIRCLE_STEPS; step += 1) {
    const bearing = (step / CIRCLE_STEPS) * 2 * Math.PI;
    const pointLat = Math.asin(
      Math.sin(centerLat) * Math.cos(angularDistance) +
        Math.cos(centerLat) * Math.sin(angularDistance) * Math.cos(bearing)
    );

    const pointLng =
      centerLng +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(centerLat),
        Math.cos(angularDistance) - Math.sin(centerLat) * Math.sin(pointLat)
      );

    coordinates.push([((toDegrees(pointLng) + 540) % 360) - 180, toDegrees(pointLat)]);
  }

  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [coordinates],
        },
        properties: {},
      },
    ],
  };
};

const emojiId = (emoji) =>
  `emoji-icon-${Array.from(emoji || DEFAULT_EMOJI)
    .map((char) => char.codePointAt(0)?.toString(16))
    .filter(Boolean)
    .join("-")}`;

const renderEmojiImage = async (emoji) => {
  const size = 72;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;

  const context = canvas.getContext("2d");
  if (!context) return null;

  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = `${Math.round(size * 0.7)}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  context.fillText(emoji || DEFAULT_EMOJI, size / 2, size / 2 + 1);

  return createImageBitmap(canvas);
};

const pinBounceKey = (pin) => pin?.id ?? pin?.__key ?? null;

const parseApprovedAtMs = (value) => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const isoLike = trimmed.replace(" ", "T");
    let ms = Date.parse(isoLike);
    if (!Number.isFinite(ms)) {
      const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?$/.exec(
        trimmed
      );
      if (match) {
        const [, ymd, hms, offHour, offMin] = match;
        const offset = `${offHour}:${offMin || "00"}`;
        ms = Date.parse(`${ymd}T${hms}${offset}`);
      } else {
        ms = Date.parse(`${isoLike}Z`);
      }
    }
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

const formatLabelText = (pin) => {
  if (pin.__kind === "pending") return "Pending";
  const nickname = pin.nickname?.toString().trim() || "Unknown";
  const base = nickname.length > 12 ? `${nickname.slice(0, 11)}…` : nickname;
  const gender = getGenderAbbreviation(pin.genders, pin.gender_identity);
  const age = pin.age ? `${pin.age}` : "";
  const detail = [age, gender].filter(Boolean).join(" · ");
  return detail ? `${base}\n${detail}` : base;
};

const getHoverLabelContent = (node) => {
  if (!node) return null;
  if (node.isBadge) {
    if (!node.cityTitle) return null;
    return {
      primary: node.cityTitle,
      secondary: null,
      isCluster: true,
      isPending: false,
    };
  }
  if (node.category === "pending" || node.pin?.__kind === "pending") {
    return {
      primary: "Pending",
      secondary: null,
      isCluster: false,
      isPending: true,
    };
  }
  const pin = node.pin;
  if (!pin) return null;
  const nickname = pin.nickname?.toString().trim() || "Unknown";
  const gender = getGenderAbbreviation(pin.genders, pin.gender_identity);
  const age = pin.age ? `${pin.age}` : "";
  const detail = [age, gender].filter(Boolean).join(" · ");
  return {
    primary: nickname,
    secondary: detail || null,
    isCluster: false,
    isPending: false,
  };
};

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

const getMapProjectionType = (map) => {
  const info = map?.getProjection?.();
  if (typeof info === "string") return info === "globe" ? "globe" : "mercator";
  const name = info?.type || info?.name;
  return name === "globe" ? "globe" : "mercator";
};

const getMapEffectiveBearing = (map) => {
  const bearing = typeof map?.getBearing === "function" ? map.getBearing() : 0;
  const roll = typeof map?.getRoll === "function" ? map.getRoll() : 0;
  return (Number.isFinite(bearing) ? bearing : 0) + (Number.isFinite(roll) ? roll : 0);
};

const getOffsetTransform = (map, globeMetrics = null) => {
  const bearingDeg = getMapEffectiveBearing(map);
  if (globeMetrics?.isLowZoomGlobe) {
    const center = map?.getCenter?.();
    return createOffsetTransform({
      bearingDeg,
      isLowZoomGlobe: true,
      centerLng: center?.lng ?? 0,
      centerLat: center?.lat ?? 0,
    });
  }
  return createOffsetTransform({ bearingDeg, isLowZoomGlobe: false });
};

function MapView({
  pins,
  pendingPins = [],
  onMapClick,
  onPinSelect,
  pendingLocation,
  pendingIcon,
  selectedPinId,
  pinCloseRestoreToken = 0,
  enableAddMode = false,
  crosshairMode = false,
  crosshairIcon = "📍",
  onCrosshairLocationChange = null,
  crosshairRadiusLocation = null,
  panelPlacement = "side",
  titleCardBounds = { top: 0, bottom: 0, height: 0 },
  pinPanelBounds = null,
  activePanelBounds = null,
  projection = "mercator",
  onMapReady = () => {},
  onMapError = () => {},
}) {
  const { mode: themeMode } = useTheme();
  const mapContainerRef = useRef(null);
  const mapRef = useRef(null);
  const overlayElRef = useRef(null);
  const [overlayHost, setOverlayHost] = useState(null);
  const onMapClickRef = useRef(onMapClick);
  const onPinSelectRef = useRef(onPinSelect);
  const onMapReadyRef = useRef(onMapReady);
  const onMapErrorRef = useRef(onMapError);
  const enableAddModeRef = useRef(enableAddMode);
  const crosshairModeRef = useRef(crosshairMode);
  const onCrosshairLocationChangeRef = useRef(onCrosshairLocationChange);
  const titleCardBoundsRef = useRef(titleCardBounds);
  const activePanelBoundsRef = useRef(activePanelBounds);
  const pinPanelBoundsRef = useRef(pinPanelBounds);
  const lastAddFocusLocationRef = useRef(null);
  const lastAddFocusPaddingRef = useRef(null);

  const [crosshairPos, setCrosshairPos] = useState(null);
  const [isCrosshairMoving, setIsCrosshairMoving] = useState(false);

  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapError, setMapError] = useState(null);
  const [resolvedStyle, setResolvedStyle] = useState(null);
  const [resolvedStyleKey, setResolvedStyleKey] = useState(null);
  const [styleAttemptIndex, setStyleAttemptIndex] = useState(0);
  const loadedIconsRef = useRef(new Set());
  const loadingIconsRef = useRef(new Map());

  // Structural overlay state: updated ONLY on zoom-bucket change, filter/pin change,
  // viewport window shift, or exit-ghost cleanup — never every pan frame.
  const [mountedNodes, setMountedNodes] = useState([]);
  const [exitingNodes, setExitingNodes] = useState([]);
  const [mountedLabels, setMountedLabels] = useState([]);
  const [hoveredNodeKey, setHoveredNodeKey] = useState(null);
  const [focusedNodeKey, setFocusedNodeKey] = useState(null);

  const [timeNow, setTimeNow] = useState(() => Date.now());
  const [viewedPinIds, setViewedPinIds] = useState(() => new Set());
  const [activeBounces, setActiveBounces] = useState(() => new Set());

  // Direct-DOM zero-lag sync refs.
  const measureContextRef = useRef(null);
  const clustersRef = useRef([]);
  const allNodesRef = useRef([]);
  const pinMembershipRef = useRef(new Map());
  const prevSlotMapRef = useRef(null);
  const prevVisibleKeysRef = useRef(null);
  const mountedNodesRef = useRef([]);
  const exitingNodesRef = useRef([]);
  const mountedLabelsRef = useRef([]);
  const pinElMapRef = useRef(new Map());
  const labelElMapRef = useRef(new Map());
  const hoverLabelElRef = useRef(null);
  const activeHoverNodeRef = useRef(null);
  const lastStyleCacheRef = useRef(new Map());
  const currentZoomBucketRef = useRef(null);
  const currentLayoutZoomRef = useRef(null);
  const currentLayoutGlobeLatRef = useRef(null);
  const currentProjectionForClustersRef = useRef(null);
  const hasInitialLayoutRef = useRef(false);
  const lastWindowCenterRef = useRef(null);
  const lastWindowBearingRef = useRef(0);
  const snapTrackerRef = useRef(null);
  if (!snapTrackerRef.current) {
    snapTrackerRef.current = new PinSnapTracker();
  }
  const animRafRef = useRef(null);
  const exitCleanupPendingRef = useRef(false);

  // Drag-vs-click guard so dragging across a cluster pans the map cleanly.
  const pointerDownRef = useRef({ active: false, x: 0, y: 0, dragged: false });

  const isMountedRef = useRef(true);
  const lastEasedPinIdRef = useRef(null);
  const previousCameraBeforePinRef = useRef(null);
  const snapshottedPinIdRef = useRef(null);
  const justFocusedClusterRef = useRef(false);
  const lastPinCloseRestoreTokenRef = useRef(pinCloseRestoreToken);
  const lastCameraRef = useRef(buildDefaultCameraState());
  const currentStyleKeyRef = useRef(null);
  const cameraEaseFrameRef = useRef(null);
  const bounceTimersRef = useRef(new Map());
  const bounceWaveTimeoutsRef = useRef(new Set());
  const bounceWaveTriggeredRef = useRef(false);

  const mapPalette = useMemo(() => MAP_PALETTES[themeMode] || MAP_PALETTES.light, [themeMode]);
  const styleUrlMemo = useMemo(() => {
    const candidates =
      themeMode === "dark" ? STYLE_CANDIDATES.dark || [] : STYLE_CANDIDATES.light || [];
    return candidates[styleAttemptIndex] || null;
  }, [styleAttemptIndex, themeMode]);
  const projectionName = projection === "globe" ? "globe" : "mercator";
  const projectionNameRef = useRef(projectionName);

  useEffect(() => {
    projectionNameRef.current = projectionName;
  }, [projectionName]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onMapReadyRef.current = onMapReady;
  }, [onMapReady]);

  useEffect(() => {
    onMapErrorRef.current = onMapError;
  }, [onMapError]);

  const setMapErrorMessage = useCallback((message) => {
    setMapError(message);
    if (message && import.meta.env.DEV) {
      console.error("[MapView] map error:", message);
    }
    onMapErrorRef.current?.(message);
  }, []);

  useEffect(() => {
    onMapClickRef.current = onMapClick;
  }, [onMapClick]);

  useEffect(() => {
    onPinSelectRef.current = onPinSelect;
  }, [onPinSelect]);

  useEffect(() => {
    enableAddModeRef.current = enableAddMode;
    if (enableAddMode) {
      setHoveredNodeKey(null);
      setFocusedNodeKey(null);
    }
    syncTransformsRef.current?.();
  }, [enableAddMode]);

  useEffect(() => {
    crosshairModeRef.current = crosshairMode;
    if (!crosshairMode) {
      setIsCrosshairMoving(false);
    }
  }, [crosshairMode]);

  useEffect(() => {
    onCrosshairLocationChangeRef.current = onCrosshairLocationChange;
  }, [onCrosshairLocationChange]);

  useEffect(() => {
    titleCardBoundsRef.current = titleCardBounds;
  }, [titleCardBounds]);

  useEffect(() => {
    activePanelBoundsRef.current = activePanelBounds;
  }, [activePanelBounds]);

  useEffect(() => {
    pinPanelBoundsRef.current = pinPanelBounds;
  }, [pinPanelBounds]);

  const getCrosshairScreenPoint = useCallback((map) => {
    const container = map?.getContainer?.();
    const width = container?.clientWidth || 0;
    const height = container?.clientHeight || 0;
    const topBound = Math.max(0, titleCardBoundsRef.current?.bottom || 0);
    const panelTop = activePanelBoundsRef.current?.top ?? pinPanelBoundsRef.current?.top;
    const bottomBound =
      typeof panelTop === "number" && panelTop > topBound + 60
        ? panelTop
        : Math.round(height * 0.72);
    const minY = topBound + 30;
    const maxY = Math.max(minY, bottomBound - 30);
    return {
      x: width / 2,
      y: clampValue((topBound + bottomBound) / 2, minY, maxY),
      topBound,
      bottomBound,
      containerHeight: height,
    };
  }, []);

  useEffect(() => {
    if (!mapLoaded || typeof window === "undefined" || !window.visualViewport) return undefined;
    let rafId = null;
    const handleVisualViewportResize = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        mapRef.current?.resize();
      });
    };
    window.visualViewport.addEventListener("resize", handleVisualViewportResize);
    return () => {
      window.visualViewport.removeEventListener("resize", handleVisualViewportResize);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [mapLoaded]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const intervalId = window.setInterval(() => setTimeNow(Date.now()), 60000);
    return () => window.clearInterval(intervalId);
  }, []);

  useEffect(() => {
    const canvas = document.createElement("canvas");
    measureContextRef.current = canvas.getContext("2d");
  }, []);

  const ensureEmojiImage = useCallback(async (emoji) => {
    const map = mapRef.current;
    if (!map) return null;

    const id = emojiId(emoji);
    if (loadedIconsRef.current.has(id) || map.hasImage(id)) {
      loadedIconsRef.current.add(id);
      return id;
    }

    if (loadingIconsRef.current.has(id)) {
      return loadingIconsRef.current.get(id);
    }

    const loadPromise = (async () => {
      const imageBitmap = await renderEmojiImage(emoji || DEFAULT_EMOJI);
      if (imageBitmap && mapRef.current && !mapRef.current.hasImage(id)) {
        mapRef.current.addImage(id, imageBitmap, { pixelRatio: 2 });
        loadedIconsRef.current.add(id);
      }
      return id;
    })();

    loadingIconsRef.current.set(id, loadPromise);
    try {
      return await loadPromise;
    } finally {
      loadingIconsRef.current.delete(id);
    }
  }, []);

  const installCustomLayers = useCallback(
    async (mapInstance) => {
      const map = mapInstance || mapRef.current;
      if (!map) return;

      if (!map.getSource("pending-pin")) {
        map.addSource("pending-pin", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
      }

      if (!map.getSource("pending-radius")) {
        map.addSource("pending-radius", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
      }

      if (!map.getLayer("pending-radius-fill")) {
        map.addLayer({
          id: "pending-radius-fill",
          type: "fill",
          source: "pending-radius",
          paint: {
            "fill-color": mapPalette.overlayRadiusFill,
            "fill-opacity": 1,
          },
        });
      } else {
        map.setPaintProperty("pending-radius-fill", "fill-color", mapPalette.overlayRadiusFill);
      }

      if (!map.getLayer("pending-radius-outline")) {
        map.addLayer({
          id: "pending-radius-outline",
          type: "line",
          source: "pending-radius",
          paint: {
            "line-color": mapPalette.overlayRadiusStroke,
            "line-width": 2,
            "line-dasharray": [2, 2],
          },
        });
      } else {
        map.setPaintProperty("pending-radius-outline", "line-color", mapPalette.overlayRadiusStroke);
      }

      if (!map.getLayer("pending-pin-layer")) {
        map.addLayer({
          id: "pending-pin-layer",
          type: "circle",
          source: "pending-pin",
          paint: {
            "circle-radius": 14,
            "circle-color": mapPalette.pendingCircle || "#ffffff",
            "circle-stroke-width": 3,
            "circle-stroke-color": mapPalette.overlayPendingStroke,
          },
        });
      } else {
        map.setPaintProperty("pending-pin-layer", "circle-stroke-color", mapPalette.overlayPendingStroke);
        map.setPaintProperty("pending-pin-layer", "circle-color", mapPalette.pendingCircle || "#ffffff");
      }

      if (!map.getLayer("pending-pin-emoji")) {
        map.addLayer({
          id: "pending-pin-emoji",
          type: "symbol",
          source: "pending-pin",
          layout: {
            "icon-image": ["coalesce", ["get", "iconImageId"], emojiId(DEFAULT_EMOJI)],
            "icon-size": 0.55,
            "icon-allow-overlap": true,
          },
          paint: {
            "icon-halo-color": "#ffffff",
            "icon-halo-width": 1,
          },
        });
      }

      await ensureEmojiImage(DEFAULT_EMOJI);
      await ensureEmojiImage(PENDING_REVIEW_EMOJI);
    },
    [ensureEmojiImage, mapPalette]
  );

  const combinedPins = useMemo(() => {
    const approved = (pins || []).map((pin, index) => {
      const approvedAtMs = parseApprovedAtMs(pin?.approved_at ?? pin?.approvedAt ?? pin?.approvedAtMs);
      return {
        ...pin,
        approvedAtMs: Number.isFinite(approvedAtMs) ? approvedAtMs : null,
        __kind: "approved",
        __order: index,
        __key: `approved-${pin.id ?? index}`,
      };
    });

    const pending = (pendingPins || []).map((pin, index) => ({
      ...pin,
      __kind: "pending",
      icon: PENDING_REVIEW_EMOJI,
      nickname: pin.nickname || "Pending",
      __order: index,
      __key: `pending-${pin.id ?? `${pin.lat}-${pin.lng}-${index}`}`,
    }));

    return [...approved, ...pending];
  }, [pins, pendingPins]);

  const combinedPinsRef = useRef(combinedPins);
  useEffect(() => {
    combinedPinsRef.current = combinedPins;
  }, [combinedPins]);

  const recentApprovedPins = useMemo(() => {
    const now = timeNow;
    const viewed = viewedPinIds;
    return combinedPins.filter((pin) => {
      if (pin.__kind !== "approved") return false;
      const key = pinBounceKey(pin);
      if (key === null || key === undefined) return false;
      if (viewed.has(key)) return false;
      const approvedAtMs = typeof pin.approvedAtMs === "number" ? pin.approvedAtMs : null;
      if (!approvedAtMs || Number.isNaN(approvedAtMs)) return false;
      if (approvedAtMs > now) return false;
      return now - approvedAtMs <= RECENT_APPROVAL_WINDOW_MS;
    });
  }, [combinedPins, timeNow, viewedPinIds]);

  const recentApprovedKeySet = useMemo(() => {
    const set = new Set();
    recentApprovedPins.forEach((pin) => {
      const key = pinBounceKey(pin);
      if (key !== null && key !== undefined) set.add(key);
    });
    return set;
  }, [recentApprovedPins]);

  const recentApprovedKeySetRef = useRef(recentApprovedKeySet);
  const selectedPinIdRef = useRef(selectedPinId);
  useEffect(() => {
    recentApprovedKeySetRef.current = recentApprovedKeySet;
  }, [recentApprovedKeySet]);
  useEffect(() => {
    selectedPinIdRef.current = selectedPinId;
  }, [selectedPinId]);

  const requestCameraEase = useCallback(
    ({ center, zoom, bearing, padding, duration, easing, force = false }) => {
      const map = mapRef.current;
      if (!map || !center || typeof zoom !== "number") return;
      const normalizedPadding = normalizePadding(padding);
      if (!force && cameraMatches(map, center, zoom, normalizedPadding, bearing)) {
        lastCameraRef.current = {
          center,
          zoom,
          bearing: typeof bearing === "number" ? bearing : lastCameraRef.current?.bearing || 0,
          padding: normalizedPadding,
        };
        return;
      }
      if (cameraEaseFrameRef.current) {
        cancelAnimationFrame(cameraEaseFrameRef.current);
        cameraEaseFrameRef.current = null;
      }
      cameraEaseFrameRef.current = requestAnimationFrame(() => {
        cameraEaseFrameRef.current = null;
        map.easeTo({
          center,
          zoom,
          ...(typeof bearing === "number" ? { bearing } : {}),
          duration,
          easing,
          ...(normalizedPadding ? { padding: normalizedPadding } : {}),
        });
        lastCameraRef.current = {
          center,
          zoom,
          bearing: typeof bearing === "number" ? bearing : lastCameraRef.current?.bearing || 0,
          padding: normalizedPadding,
        };
      });
    },
    []
  );

  // Sync DOM element transforms directly from MapLibre's live projection + active snap offsets.
  const syncTransformsRef = useRef(null);
  const startAnimLoopRef = useRef(null);

  const syncHoverLabel = useCallback((globeMetricsArg) => {
    const el = hoverLabelElRef.current;
    const node = activeHoverNodeRef.current;
    const map = mapRef.current;
    if (!el || !node || !map) return;

    const container = map.getContainer?.();
    const boundsWidth = container?.clientWidth || 0;
    const boundsHeight = container?.clientHeight || 0;
    if (boundsWidth < 10 || boundsHeight < 10) return;

    const isGlobe = getMapProjectionType(map) === "globe";
    const globeMetrics =
      globeMetricsArg !== undefined
        ? globeMetricsArg
        : isGlobe
          ? getGlobeHorizonMetrics(map)
          : null;
    const offsetTransform = getOffsetTransform(map, globeMetrics);

    const tracker = snapTrackerRef.current;
    const live = tracker.livePositions.get(node.key);
    let x;
    let y;
    let scale;
    let opacityNum;

    if (live) {
      x = live.x;
      y = live.y;
      scale = live.scale;
      opacityNum = live.opacity <= 0.08 ? 0 : live.opacity;
    } else {
      const [lng, lat] = node.anchorLngLat;
      const limb = globeMetrics
        ? computeGlobeLimb(globeMetrics, lng, lat)
        : { visible: true, alpha: 1, limbScale: 1 };
      const pt = map.project([lng, lat]);
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
      const rotOff = transformNodeOffset(
        node.dx,
        node.dy,
        node.anchorLngLat,
        offsetTransform,
        limb.limbScale
      );
      x = pt.x + rotOff.dx;
      y = pt.y + rotOff.dy;
      scale = (node.scale ?? 1) * limb.limbScale;
      opacityNum = limb.visible && limb.alpha > 0.08 ? limb.alpha : 0;
    }

    if (opacityNum <= 0.08) {
      el.style.opacity = "0";
      return;
    }

    const labelWidth = el.offsetWidth;
    const labelHeight = el.offsetHeight;
    const pinExtent = PIN_RADIUS * scale;
    const rightLeft = x + pinExtent + HOVER_LABEL_GAP_PX;
    const leftLeft = x - pinExtent - HOVER_LABEL_GAP_PX - labelWidth;
    const fitsRight = rightLeft + labelWidth <= boundsWidth - HOVER_LABEL_EDGE_MARGIN_PX;
    const fitsLeft = leftLeft >= HOVER_LABEL_EDGE_MARGIN_PX;
    const screenOff = transformNodeOffset(
      node.dx,
      node.dy,
      node.anchorLngLat,
      offsetTransform,
      1
    );
    const preferLeft = !node.isBadge && screenOff.dx < -1;

    let side;
    if (preferLeft) {
      side = fitsLeft ? "left" : fitsRight ? "right" : x >= boundsWidth / 2 ? "left" : "right";
    } else {
      side = fitsRight ? "right" : fitsLeft ? "left" : x >= boundsWidth / 2 ? "left" : "right";
    }

    const minLeft = HOVER_LABEL_EDGE_MARGIN_PX;
    const maxLeft = Math.max(minLeft, boundsWidth - labelWidth - HOVER_LABEL_EDGE_MARGIN_PX);
    const left = clampValue(side === "left" ? leftLeft : rightLeft, minLeft, maxLeft);

    const minTop = HOVER_LABEL_EDGE_MARGIN_PX;
    const maxTop = Math.max(minTop, boundsHeight - labelHeight - HOVER_LABEL_EDGE_MARGIN_PX);
    const top = clampValue(y - labelHeight / 2, minTop, maxTop);

    if (el.dataset.side !== side) {
      el.dataset.side = side;
    }
    el.style.transform = `translate3d(${left.toFixed(2)}px, ${top.toFixed(2)}px, 0)`;
    el.style.opacity = opacityNum.toFixed(3);
  }, []);

  const syncTransforms = useCallback((nowArg) => {
    const map = mapRef.current;
    if (!map) return false;

    const now = typeof nowArg === "number" ? nowArg : performance.now();
    const isGlobe = getMapProjectionType(map) === "globe";
    const globeMetrics = isGlobe ? getGlobeHorizonMetrics(map) : null;
    const offsetTransform = getOffsetTransform(map, globeMetrics);
    if (overlayElRef.current) {
      overlayElRef.current.classList.toggle(
        "is-globe-low",
        Boolean(globeMetrics?.isLowZoomGlobe)
      );
    }
    const tracker = snapTrackerRef.current;
    const pinEls = pinElMapRef.current;
    const labelEls = labelElMapRef.current;
    const styleCacheMap = lastStyleCacheRef.current;

    let anyActive = false;

    const applyNodeStyle = (node, isExiting) => {
      const el = pinEls.get(node.key);
      if (!el) return;

      const [lng, lat] = node.anchorLngLat;
      const limb = globeMetrics
        ? computeGlobeLimb(globeMetrics, lng, lat)
        : { visible: true, alpha: 1, limbScale: 1 };

      const pt = map.project([lng, lat]);
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;

      const snap = tracker.sample(node.key, node.scale ?? 1, now);
      if (snap.active) anyActive = true;

      const rotOff = transformNodeOffset(
        node.dx,
        node.dy,
        node.anchorLngLat,
        offsetTransform,
        limb.limbScale
      );
      const x = pt.x + rotOff.dx + snap.dx;
      const y = pt.y + rotOff.dy + snap.dy;
      const finalScale = snap.scale * limb.limbScale;
      let rimFade = 1;
      if (globeMetrics) {
        const distFromCenter = Math.hypot(
          x - globeMetrics.globeCenterPx.x,
          y - globeMetrics.globeCenterPx.y
        );
        const rimLimit = globeMetrics.globeScreenRadius - (PIN_RADIUS * finalScale + 1);
        rimFade = clamp01((rimLimit - distFromCenter) / 22);
      }
      const finalOpacity = limb.visible ? limb.alpha * rimFade * snap.opacity : 0;

      if (!isExiting) {
        tracker.recordLive(node.key, x, y, finalScale, finalOpacity);
      }

      const transform = `translate3d(${(x - PIN_RADIUS).toFixed(2)}px, ${(y - PIN_RADIUS).toFixed(2)}px, 0) scale(${finalScale.toFixed(3)})`;
      const opacity = finalOpacity.toFixed(3);
      const pointerEvents = !isExiting && !enableAddModeRef.current && finalOpacity > 0.08 ? "auto" : "none";

      const prev = styleCacheMap.get(node.key);
      if (!prev || prev.transform !== transform) {
        el.style.transform = transform;
      }
      if (!prev || prev.opacity !== opacity) {
        el.style.opacity = opacity;
      }
      if (!prev || prev.pointerEvents !== pointerEvents) {
        el.style.pointerEvents = pointerEvents;
      }
      if (prev) {
        prev.transform = transform;
        prev.opacity = opacity;
        prev.pointerEvents = pointerEvents;
      } else {
        styleCacheMap.set(node.key, { transform, opacity, pointerEvents });
      }
    };

    const mNodes = mountedNodesRef.current;
    for (let i = 0; i < mNodes.length; i += 1) {
      applyNodeStyle(mNodes[i], false);
    }

    const eNodes = exitingNodesRef.current;
    for (let i = 0; i < eNodes.length; i += 1) {
      applyNodeStyle(eNodes[i], true);
    }

    const mLabels = mountedLabelsRef.current;
    for (let i = 0; i < mLabels.length; i += 1) {
      const label = mLabels[i];
      const el = labelEls.get(label.key);
      if (!el) continue;

      const live = tracker.livePositions.get(label.pinKey);
      let x;
      let y;
      let opacityNum;
      if (live) {
        x = live.x;
        y = live.y;
        opacityNum = live.opacity <= 0.08 ? 0 : live.opacity;
      } else {
        const [lng, lat] = label.anchorLngLat;
        const limb = globeMetrics
          ? computeGlobeLimb(globeMetrics, lng, lat)
          : { visible: true, alpha: 1, limbScale: 1 };
        const pt = map.project([lng, lat]);
        const rotOff = transformNodeOffset(
          label.pinDx,
          label.pinDy,
          label.anchorLngLat,
          offsetTransform,
          limb.limbScale
        );
        x = pt.x + rotOff.dx;
        y = pt.y + rotOff.dy;
        opacityNum = limb.visible && limb.alpha > 0.08 ? limb.alpha : 0;
      }

      const transform = `translate3d(${(x + label.offsetX).toFixed(2)}px, ${(y + label.offsetY).toFixed(2)}px, 0)`;
      const opacity = opacityNum.toFixed(3);
      const prev = styleCacheMap.get(label.key);
      if (!prev || prev.transform !== transform) {
        el.style.transform = transform;
      }
      if (!prev || prev.opacity !== opacity) {
        el.style.opacity = opacity;
      }
      if (prev) {
        prev.transform = transform;
        prev.opacity = opacity;
      } else {
        styleCacheMap.set(label.key, { transform, opacity, pointerEvents: "none" });
      }
    }

    // Keep any active hover label glued to its hovered pin/badge on every pan/zoom/animation frame.
    syncHoverLabel(globeMetrics);

    // Prune completed exiting ghost nodes once their animation finishes.
    if (eNodes.length > 0 && !exitCleanupPendingRef.current) {
      const pruned = tracker.pruneExpiredExiting(eNodes, now);
      if (pruned !== eNodes) {
        exitCleanupPendingRef.current = true;
        exitingNodesRef.current = pruned;
        if (isMountedRef.current) {
          setExitingNodes(pruned);
        }
      }
    }

    return anyActive;
  }, [syncHoverLabel]);

  const startAnimLoop = useCallback(() => {
    if (animRafRef.current !== null) return;
    const tick = () => {
      animRafRef.current = null;
      if (!isMountedRef.current) return;
      const now = performance.now();
      const stillActive = syncTransformsRef.current?.(now);
      if (stillActive && snapTrackerRef.current.hasActiveTracks(now)) {
        animRafRef.current = requestAnimationFrame(tick);
      }
    };
    animRafRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    syncTransformsRef.current = syncTransforms;
    startAnimLoopRef.current = startAnimLoop;
  }, [syncTransforms, startAnimLoop]);

  const filterNodesToViewport = useCallback((nodes, map, globeMetrics, bounds) => {
    const visibleEntries = [];
    const mounted = [];
    const pad = VIEWPORT_MOUNT_PAD_PX;
    const selId = selectedPinIdRef.current;
    const offsetTransform = getOffsetTransform(map, globeMetrics);

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const [lng, lat] = node.anchorLngLat;
      let limbAlpha = 1;
      let limbScale = 1;
      if (globeMetrics) {
        const limb = computeGlobeLimb(globeMetrics, lng, lat);
        if (!limb.visible) continue;
        limbAlpha = limb.alpha;
        limbScale = limb.limbScale;
      }
      const pt = map.project([lng, lat]);
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      const rotOff = transformNodeOffset(
        node.dx,
        node.dy,
        node.anchorLngLat,
        offsetTransform,
        limbScale
      );
      const x = pt.x + rotOff.dx;
      const y = pt.y + rotOff.dy;
      let rimFade = 1;
      if (globeMetrics) {
        const distFromCenter = Math.hypot(
          x - globeMetrics.globeCenterPx.x,
          y - globeMetrics.globeCenterPx.y
        );
        const rimLimit =
          globeMetrics.globeScreenRadius - (PIN_RADIUS * (node.scale ?? 1) * limbScale + 1);
        rimFade = clamp01((rimLimit - distFromCenter) / 22);
      }
      const isSelected = selId !== null && selId !== undefined && node.pin?.id === selId;
      if (
        !isSelected &&
        (x < -pad || x > bounds.width + pad || y < -pad || y > bounds.height + pad)
      ) {
        continue;
      }
      mounted.push(node);
      // Exclude pins near the globe horizon rim from label placement so text never hangs off-globe.
      if (
        (!globeMetrics || (limbAlpha >= 0.72 && rimFade >= 0.85)) &&
        x >= -60 &&
        x <= bounds.width + 60 &&
        y >= -60 &&
        y <= bounds.height + 60
      ) {
        visibleEntries.push({ node, x, y });
      }
    }

    return { mounted, visibleEntries };
  }, []);

  const refreshViewportWindow = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const container = map.getContainer?.();
    const bounds = {
      width: container?.clientWidth || 0,
      height: container?.clientHeight || 0,
    };
    if (bounds.width < 10 || bounds.height < 10) return;

    const isGlobe = getMapProjectionType(map) === "globe";
    const globeMetrics = isGlobe ? getGlobeHorizonMetrics(map) : null;
    const mapCenter = map.getCenter();
    if (mapCenter) {
      lastWindowCenterRef.current = { lng: mapCenter.lng, lat: mapCenter.lat };
    }
    lastWindowBearingRef.current = getMapEffectiveBearing(map);

    const { mounted, visibleEntries } = filterNodesToViewport(
      allNodesRef.current,
      map,
      globeMetrics,
      bounds
    );
    const labels = computeDeclutteredLabels(visibleEntries, bounds, measureContextRef.current);

    if (!sameNodeKeyList(mountedNodesRef.current, mounted)) {
      mountedNodesRef.current = mounted;
      setMountedNodes(mounted);
    }
    if (!sameLabelList(mountedLabelsRef.current, labels)) {
      mountedLabelsRef.current = labels;
      setMountedLabels(labels);
    }
  }, [filterNodesToViewport]);

  const recomputeTopology = useCallback(
    ({ animate = true, reuseClusters = false, forceBucket = null } = {}) => {
      const map = mapRef.current;
      if (!map) return;

      const container = map.getContainer?.();
      const bounds = {
        width: container?.clientWidth || 0,
        height: container?.clientHeight || 0,
      };
      if (bounds.width < 10 || bounds.height < 10) return;

      const liveZoom = map.getZoom();
      const projectionType = getMapProjectionType(map);
      const nextBucket =
        forceBucket !== null
          ? forceBucket
          : quantizeZoom(liveZoom, currentZoomBucketRef.current, MIN_MAP_ZOOM, MAX_MAP_ZOOM);

      const projectionChanged =
        currentProjectionForClustersRef.current !== null &&
        currentProjectionForClustersRef.current !== projectionType;

      if (combinedPinsRef.current.length === 0 || projectionChanged) {
        prevSlotMapRef.current = null;
        prevVisibleKeysRef.current = null;
      }

      if (
        !reuseClusters ||
        clustersRef.current.length === 0 ||
        currentZoomBucketRef.current !== nextBucket ||
        currentProjectionForClustersRef.current !== projectionType
      ) {
        clustersRef.current = buildDeterministicClusters(
          combinedPinsRef.current,
          nextBucket,
          projectionType
        );
        currentZoomBucketRef.current = nextBucket;
        currentProjectionForClustersRef.current = projectionType;
      }

      const isGlobe = projectionType === "globe";
      const mapCenter = map.getCenter();
      const globeCenterLat =
        isGlobe && nextBucket < GLOBE_CLUSTER_MAX_ZOOM && mapCenter ? mapCenter.lat : null;

      const useSticky = animate && hasInitialLayoutRef.current && !projectionChanged;
      const { nodes, pinMembership, slotMap, visibleKeys } = layoutClustersOnHexLattice(
        clustersRef.current,
        {
          selectedPinId: selectedPinIdRef.current,
          recentApprovedKeySet: recentApprovedKeySetRef.current,
          prevSlotMap: useSticky ? prevSlotMapRef.current : null,
          prevVisibleKeys: useSticky ? prevVisibleKeysRef.current : null,
          formatLabel: formatLabelText,
          defaultEmoji: DEFAULT_EMOJI,
          pendingEmoji: PENDING_REVIEW_EMOJI,
          layoutZoom: liveZoom,
          globeCenterLat,
        }
      );

      currentLayoutZoomRef.current = liveZoom;
      currentLayoutGlobeLatRef.current = globeCenterLat;

      prevSlotMapRef.current = slotMap;
      prevVisibleKeysRef.current = visibleKeys;

      const prevMounted = mountedNodesRef.current;
      allNodesRef.current = nodes;
      pinMembershipRef.current = pinMembership;

      const globeMetrics = isGlobe ? getGlobeHorizonMetrics(map) : null;
      const offsetTransform = getOffsetTransform(map, globeMetrics);
      if (mapCenter) {
        lastWindowCenterRef.current = { lng: mapCenter.lng, lat: mapCenter.lat };
      }
      lastWindowBearingRef.current = getMapEffectiveBearing(map);

      const { mounted, visibleEntries } = filterNodesToViewport(
        nodes,
        map,
        globeMetrics,
        bounds
      );
      const labels = computeDeclutteredLabels(visibleEntries, bounds, measureContextRef.current);

      const shouldAnimate = animate && hasInitialLayoutRef.current;
      const now = performance.now();
      const projectFn = (lngLat) => map.project(lngLat);
      const transformOffset = (node) => {
        const [lng, lat] = node.anchorLngLat;
        const limbScale = globeMetrics
          ? computeGlobeLimb(globeMetrics, lng, lat).limbScale
          : 1;
        return transformNodeOffset(
          node.dx,
          node.dy,
          node.anchorLngLat,
          offsetTransform,
          limbScale
        );
      };
      const { exitingNodes: newExiting } = snapTrackerRef.current.reconcile(
        prevMounted,
        mounted,
        pinMembership,
        projectFn,
        now,
        {
          animate: shouldAnimate,
          reducedMotion: prefersReducedMotion(),
          bounds,
          transformOffset,
        }
      );

      hasInitialLayoutRef.current = true;
      mountedNodesRef.current = mounted;
      mountedLabelsRef.current = labels;

      // Clear stale exiting nodes only if a fresh topology transition occurred.
      const nextExiting = shouldAnimate ? newExiting : [];
      exitingNodesRef.current = nextExiting;
      exitCleanupPendingRef.current = false;

      // Drop stale style cache entries for keys no longer mounted.
      const activeKeys = new Set();
      for (let i = 0; i < mounted.length; i += 1) activeKeys.add(mounted[i].key);
      for (let i = 0; i < nextExiting.length; i += 1) activeKeys.add(nextExiting[i].key);
      for (let i = 0; i < labels.length; i += 1) activeKeys.add(labels[i].key);
      lastStyleCacheRef.current.forEach((_val, k) => {
        if (!activeKeys.has(k)) lastStyleCacheRef.current.delete(k);
      });

      setMountedNodes(mounted);
      setExitingNodes(nextExiting);
      setMountedLabels(labels);

      if (shouldAnimate && snapTrackerRef.current.hasActiveTracks(now)) {
        startAnimLoopRef.current?.();
      }
    },
    [filterNodesToViewport]
  );

  const recomputeTopologyRef = useRef(recomputeTopology);
  const refreshViewportWindowRef = useRef(refreshViewportWindow);
  useEffect(() => {
    recomputeTopologyRef.current = recomputeTopology;
    refreshViewportWindowRef.current = refreshViewportWindow;
  }, [recomputeTopology, refreshViewportWindow]);

  const visibleStaticLabelPinKeys = useMemo(() => {
    const keys = new Set();
    for (let i = 0; i < mountedLabels.length; i += 1) {
      keys.add(mountedLabels[i].pinKey);
    }
    return keys;
  }, [mountedLabels]);

  const activeHoverNode = useMemo(() => {
    const targetKey = hoveredNodeKey ?? focusedNodeKey;
    if (!targetKey) return null;
    const node = mountedNodes.find((candidate) => candidate.key === targetKey);
    if (!node || node.isExiting) return null;
    if (!node.isBadge && visibleStaticLabelPinKeys.has(node.key)) return null;
    return node;
  }, [focusedNodeKey, hoveredNodeKey, mountedNodes, visibleStaticLabelPinKeys]);

  const activeHoverContent = useMemo(
    () => getHoverLabelContent(activeHoverNode),
    [activeHoverNode]
  );

  // Keep active hover label synced without re-running full node transforms on hover change.
  useLayoutEffect(() => {
    activeHoverNodeRef.current = activeHoverNode;
    if (activeHoverNode) {
      syncHoverLabel();
    }
  }, [activeHoverNode, syncHoverLabel]);

  // Synchronously position DOM elements right after React commits new mounted nodes/labels
  // so newly rendered nodes never flash at (0, 0).
  useLayoutEffect(() => {
    exitCleanupPendingRef.current = false;
    syncTransforms();
  }, [mountedNodes, exitingNodes, mountedLabels, syncTransforms]);

  // Recent approved pin bounce timers.
  const stopBounceForKey = useCallback((pinKey) => {
    const timers = bounceTimersRef.current;
    const entry = timers.get(pinKey);
    if (entry?.nextTimeout) clearTimeout(entry.nextTimeout);
    if (entry?.endTimeout) clearTimeout(entry.endTimeout);
    timers.delete(pinKey);
    setActiveBounces((prev) => {
      if (!prev.has(pinKey)) return prev;
      const next = new Set(prev);
      next.delete(pinKey);
      return next;
    });
  }, []);

  const scheduleBounce = useCallback((pinKey, delayMs = BOUNCE_INTERVAL_MS) => {
    if (!isMountedRef.current) return;
    if (pinKey === null || pinKey === undefined) return;
    const timers = bounceTimersRef.current;
    const runBounce = () => {
      if (!isMountedRef.current) return;
      setActiveBounces((prev) => {
        if (prev.has(pinKey)) return prev;
        const next = new Set(prev);
        next.add(pinKey);
        return next;
      });

      const endId = setTimeout(() => {
        if (!isMountedRef.current) return;
        setActiveBounces((prev) => {
          if (!prev.has(pinKey)) return prev;
          const next = new Set(prev);
          next.delete(pinKey);
          return next;
        });
        scheduleBounce(pinKey, BOUNCE_INTERVAL_MS);
      }, BOUNCE_DURATION_MS);

      timers.set(pinKey, { nextTimeout: null, endTimeout: endId });
    };

    const existing = timers.get(pinKey);
    if (existing?.nextTimeout) clearTimeout(existing.nextTimeout);
    if (existing?.endTimeout) clearTimeout(existing.endTimeout);

    const timeoutId = setTimeout(runBounce, Math.max(0, delayMs));
    timers.set(pinKey, { nextTimeout: timeoutId, endTimeout: null });
  }, []);

  useEffect(() => {
    const timers = bounceTimersRef.current;
    const activeKeys = new Set(
      recentApprovedPins
        .map((pin) => pinBounceKey(pin))
        .filter((key) => key !== null && key !== undefined)
    );

    timers.forEach((_entry, key) => {
      if (activeKeys.has(key)) return;
      stopBounceForKey(key);
    });

    activeKeys.forEach((key) => {
      if (timers.has(key)) return;
      scheduleBounce(key, Math.random() * BOUNCE_INTERVAL_MS);
    });
  }, [recentApprovedPins, scheduleBounce, stopBounceForKey]);

  useEffect(
    () => () => {
      bounceTimersRef.current.forEach((entry) => {
        if (entry?.nextTimeout) clearTimeout(entry.nextTimeout);
        if (entry?.endTimeout) clearTimeout(entry.endTimeout);
      });
      bounceTimersRef.current.clear();
      bounceWaveTimeoutsRef.current.forEach((id) => clearTimeout(id));
      bounceWaveTimeoutsRef.current.clear();
    },
    []
  );

  useEffect(() => {
    if (bounceWaveTriggeredRef.current) return;
    if (!mapLoaded) return;
    const map = mapRef.current;
    if (!map) return;

    const container = map.getContainer?.();
    const width = container?.clientWidth || 0;
    const height = container?.clientHeight || 0;
    if (width === 0 || height === 0) return;

    if (recentApprovedKeySet.size === 0) return;
    if (mountedNodes.length === 0) return;

    const isGlobe = getMapProjectionType(map) === "globe";
    const globeMetrics = isGlobe ? getGlobeHorizonMetrics(map) : null;
    const offsetTransform = getOffsetTransform(map, globeMetrics);

    const candidateNodes = mountedNodes
      .filter((node) => node?.pin && recentApprovedKeySet.has(pinBounceKey(node.pin)))
      .map((node) => {
        const live = snapTrackerRef.current.livePositions.get(node.key);
        if (live) {
          return { node, x: live.x, y: live.y };
        }
        const pt = map.project(node.anchorLngLat);
        const limbScale = globeMetrics
          ? computeGlobeLimb(globeMetrics, node.anchorLngLat[0], node.anchorLngLat[1]).limbScale
          : 1;
        const rotOff = transformNodeOffset(
          node.dx,
          node.dy,
          node.anchorLngLat,
          offsetTransform,
          limbScale
        );
        return { node, x: pt.x + rotOff.dx, y: pt.y + rotOff.dy };
      })
      .filter(
        ({ x, y }) =>
          x >= -PIN_RADIUS && x <= width + PIN_RADIUS && y >= -PIN_RADIUS && y <= height + PIN_RADIUS
      );

    if (candidateNodes.length === 0) return;

    bounceWaveTriggeredRef.current = true;
    candidateNodes.sort((a, b) => b.x - a.x);
    const waveTimers = bounceWaveTimeoutsRef.current;
    candidateNodes.forEach(({ node }, index) => {
      const key = pinBounceKey(node.pin);
      if (key !== null && key !== undefined) {
        const timerId = setTimeout(() => {
          waveTimers.delete(timerId);
          scheduleBounce(key, 0);
        }, index * 140);
        waveTimers.add(timerId);
      }
    });
  }, [mapLoaded, mountedNodes, recentApprovedKeySet, scheduleBounce]);

  useEffect(() => {
    setStyleAttemptIndex(0);
  }, [themeMode]);

  useEffect(() => {
    const map = mapRef.current;
    const canvas = map?.getCanvas?.();
    if (!canvas) return undefined;
    const previousCursor = canvas.style.cursor;
    canvas.style.cursor = enableAddMode ? "crosshair" : "";
    return () => {
      canvas.style.cursor = previousCursor;
    };
  }, [enableAddMode]);

  useEffect(() => {
    let cancelled = false;

    const loadStyle = async () => {
      if (!styleUrlMemo) {
        setResolvedStyle(null);
        setResolvedStyleKey(null);
        setMapErrorMessage(null);
        return;
      }

      try {
        setMapErrorMessage(null);
        const cacheKey = `${styleUrlMemo}|${themeMode}`;
        const cached = cacheKey ? styleCache.get(cacheKey) : null;
        const stylePromise =
          cached ||
          (async () => {
            const response = await fetch(styleUrlMemo, { cache: "force-cache" });
            if (!response.ok) {
              let detail = "";
              try {
                detail = (await response.text())?.trim();
              } catch {
                detail = "";
              }
              const statusLabel = response.statusText || `HTTP ${response.status}`;
              throw new Error(`Style request failed (${response.status}): ${detail || statusLabel}`);
            }
            const baseStyle = await response.json();
            const styleClone = JSON.parse(JSON.stringify(baseStyle));
            return applyMutedBasemapPalette(styleClone, mapPalette);
          })().catch((err) => {
            if (cacheKey) styleCache.delete(cacheKey);
            throw err;
          });
        if (!cached && cacheKey) styleCache.set(cacheKey, stylePromise);
        const styled = await stylePromise;
        if (!cancelled) {
          setResolvedStyle(styled);
          setResolvedStyleKey(cacheKey || null);
        }
      } catch (error) {
        console.error("map style load error", error);
        if (!cancelled) {
          setResolvedStyle(null);
          setResolvedStyleKey(null);
          const hasFallback =
            (themeMode === "dark"
              ? (STYLE_CANDIDATES.dark || []).length
              : (STYLE_CANDIDATES.light || []).length) >
            styleAttemptIndex + 1;
          if (hasFallback) {
            setMapErrorMessage(
              (error?.message || "Map style failed to load") + " - trying fallback style"
            );
            setStyleAttemptIndex((prev) => prev + 1);
            return;
          }
          setMapErrorMessage(error?.message || "Map style failed to load");
        }
      }
    };

    loadStyle();
    return () => {
      cancelled = true;
    };
  }, [mapPalette, setMapErrorMessage, styleAttemptIndex, styleUrlMemo, themeMode]);

  // Initialize MapLibre once.
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current || !resolvedStyle) return;

    const initialCamera = lastCameraRef.current || buildDefaultCameraState();
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: resolvedStyle,
      center: initialCamera.center || [...DEFAULT_FALLBACK_CENTER],
      zoom: typeof initialCamera.zoom === "number" ? initialCamera.zoom : DEFAULT_FALLBACK_ZOOM,
      bearing: typeof initialCamera.bearing === "number" ? initialCamera.bearing : 0,
      pitch: 0,
      maxPitch: 0,
      pitchWithRotate: false,
      touchPitch: false,
      padding: initialCamera.padding || undefined,
      minZoom: MIN_MAP_ZOOM,
      maxZoom: MAX_MAP_ZOOM,
      fadeDuration: 0,
      maxTileCacheSize: 2048,
      maxTileCacheZoomLevels: MAX_TILE_CACHE_ZOOM_LEVELS,
      reuseMaps: true,
      renderWorldCopies: false,
      projection: { type: projectionName, name: projectionName },
    });

    map.setMaxBounds(LAND_BOUNDS);
    mapRef.current = map;
    onMapReadyRef.current?.(map);

    const recordCamera = () => {
      const center = map.getCenter();
      const padding = map.getPadding?.();
      lastCameraRef.current = {
        center: [center.lng, center.lat],
        zoom: map.getZoom(),
        bearing: typeof map.getBearing === "function" ? map.getBearing() : 0,
        padding: padding || null,
      };
    };

    const handleMoveOrZoom = () => {
      const liveZoom = map.getZoom();
      const nextBucket = quantizeZoom(
        liveZoom,
        currentZoomBucketRef.current,
        MIN_MAP_ZOOM,
        MAX_MAP_ZOOM
      );
      const currCenter = map.getCenter();
      const needsGlobeLatRefresh =
        getMapProjectionType(map) === "globe" &&
        nextBucket < GLOBE_CLUSTER_MAX_ZOOM &&
        currentZoomBucketRef.current === nextBucket &&
        currCenter &&
        currentLayoutGlobeLatRef.current !== null &&
        Math.abs(getClampedCosLat(currCenter.lat) - getClampedCosLat(currentLayoutGlobeLatRef.current)) >=
          GLOBE_MID_PAN_COS_DELTA;

      if (
        (currentLayoutZoomRef.current !== null &&
          Math.abs(liveZoom - currentLayoutZoomRef.current) >= MID_ZOOM_RECOMPUTE_DELTA) ||
        needsGlobeLatRefresh
      ) {
        recomputeTopologyRef.current?.({
          animate: true,
          reuseClusters: nextBucket === currentZoomBucketRef.current,
          forceBucket: nextBucket,
        });
      } else if (
        shortestBearingDelta(getMapEffectiveBearing(map), lastWindowBearingRef.current) >=
        WINDOW_REFRESH_BEARING_DEG
      ) {
        refreshViewportWindowRef.current?.();
      } else if (lastWindowCenterRef.current && currCenter) {
        const prevPx = map.project([lastWindowCenterRef.current.lng, lastWindowCenterRef.current.lat]);
        const currPx = map.project([currCenter.lng, currCenter.lat]);
        if (Math.hypot(currPx.x - prevPx.x, currPx.y - prevPx.y) >= WINDOW_REFRESH_SHIFT_PX) {
          refreshViewportWindowRef.current?.();
        }
      }
      syncTransformsRef.current?.();
    };

    const handleMoveStart = () => {
      if (crosshairModeRef.current) {
        setIsCrosshairMoving(true);
      }
    };

    const handleMoveEnd = () => {
      recordCamera();
      const liveZoom = map.getZoom();
      const nextBucket = quantizeZoom(
        liveZoom,
        currentZoomBucketRef.current,
        MIN_MAP_ZOOM,
        MAX_MAP_ZOOM
      );
      const currCenter = map.getCenter();
      const needsGlobeLatSettle =
        getMapProjectionType(map) === "globe" &&
        nextBucket < GLOBE_CLUSTER_MAX_ZOOM &&
        currCenter &&
        (currentLayoutGlobeLatRef.current === null ||
          Math.abs(getClampedCosLat(currCenter.lat) - getClampedCosLat(currentLayoutGlobeLatRef.current)) >=
            GLOBE_SETTLE_COS_DELTA);

      if (nextBucket !== currentZoomBucketRef.current) {
        recomputeTopologyRef.current?.({ animate: true, forceBucket: nextBucket });
      } else if (
        currentLayoutZoomRef.current === null ||
        Math.abs(liveZoom - currentLayoutZoomRef.current) >= LAYOUT_ZOOM_SETTLE_DELTA ||
        needsGlobeLatSettle
      ) {
        recomputeTopologyRef.current?.({
          animate: true,
          reuseClusters: true,
          forceBucket: currentZoomBucketRef.current,
        });
      } else {
        refreshViewportWindowRef.current?.();
      }
      syncTransformsRef.current?.();

      if (crosshairModeRef.current) {
        setIsCrosshairMoving(false);
        const pt = getCrosshairScreenPoint(map);
        const rawLngLat = map.unproject([pt.x, pt.y]);
        const clamped = clampLngLatToBounds(rawLngLat.lng, rawLngLat.lat, LAND_BOUNDS_COORDS);
        onCrosshairLocationChangeRef.current?.({ lat: clamped.lat, lng: clamped.lng });
      }
    };

    const handleResize = () => {
      refreshViewportWindowRef.current?.();
      syncTransformsRef.current?.();
    };

    const handleProjectionTransition = () => {
      const projType = getMapProjectionType(map);
      if (projType !== currentProjectionForClustersRef.current) {
        recomputeTopologyRef.current?.({ animate: false });
      }
      syncTransformsRef.current?.();
    };

    map.on("load", async () => {
      try {
        await installCustomLayers(map);
      } catch (err) {
        console.error("[MapView] installCustomLayers failed", err);
        setMapErrorMessage(err?.message || "Map layers failed to install");
        return;
      }
      currentStyleKeyRef.current = styleUrlMemo ? `${styleUrlMemo}|${themeMode}` : "inline";
      setOverlayHost(map.getCanvasContainer());
      setMapLoaded(true);
      setMapErrorMessage(null);
      recomputeTopologyRef.current?.({ animate: false });
      syncTransformsRef.current?.();
    });

    map.on("error", (evt) => {
      if (import.meta.env.DEV) console.error("[MapView] maplibre error event", evt?.error || evt);
      setMapErrorMessage(evt?.error?.message || "Map could not load");
    });

    map.on("movestart", handleMoveStart);
    map.on("move", handleMoveOrZoom);
    map.on("moveend", handleMoveEnd);
    map.on("resize", handleResize);
    map.on("projectiontransition", handleProjectionTransition);

    map.on("click", (e) => {
      if (!enableAddModeRef.current) return;
      if (e.originalEvent?.target?.closest?.(".pin-node")) return;
      if (crosshairModeRef.current) {
        const pt = getCrosshairScreenPoint(map);
        const padding = {
          top: pt.topBound,
          bottom: Math.max(0, pt.containerHeight - pt.bottomBound),
          left: 0,
          right: 0,
        };
        const currentZoom = map.getZoom();
        const targetZoom = Math.max(currentZoom, Math.min(currentZoom + 1.5, 13));
        map.easeTo({
          center: [e.lngLat.lng, e.lngLat.lat],
          zoom: targetZoom,
          padding,
          duration: 350,
        });
        return;
      }
      if (onMapClickRef.current) {
        onMapClickRef.current(e.lngLat);
      }
    });
  }, [
    getCrosshairScreenPoint,
    resolvedStyle,
    installCustomLayers,
    projectionName,
    setMapErrorMessage,
    styleUrlMemo,
    themeMode,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !resolvedStyle) return;
    const targetKey = styleUrlMemo ? `${styleUrlMemo}|${themeMode}` : null;
    if (!targetKey || resolvedStyleKey !== targetKey) return;
    if (currentStyleKeyRef.current === targetKey) return;

    setMapLoaded(false);
    loadedIconsRef.current.clear();
    loadingIconsRef.current.clear();

    const handleStyleLoad = () => {
      try {
        map.setProjection?.({ type: projectionNameRef.current, name: projectionNameRef.current });
      } catch (err) {
        if (import.meta.env.DEV) console.debug("[MapView] projection reapply skipped", err);
      }
      installCustomLayers(map).then(() => {
        currentStyleKeyRef.current = targetKey;
        setMapLoaded(true);
        recomputeTopologyRef.current?.({ animate: false });
        syncTransformsRef.current?.();
      });
    };

    map.once("style.load", handleStyleLoad);
    map.setStyle(JSON.parse(JSON.stringify(resolvedStyle)), { diff: false });

    return () => {
      map.off("style.load", handleStyleLoad);
    };
  }, [installCustomLayers, resolvedStyle, resolvedStyleKey, styleUrlMemo, themeMode]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded || typeof map.setProjection !== "function") return undefined;
    const target = projectionName;
    if (getMapProjectionType(map) === target) return undefined;

    const apply = () => {
      try {
        map.setProjection({ type: target, name: target });
        recomputeTopologyRef.current?.({ animate: false });
        syncTransformsRef.current?.();
      } catch (err) {
        console.error("[MapView] setProjection failed", err);
      }
    };

    if (!map.isStyleLoaded || map.isStyleLoaded()) {
      apply();
      return undefined;
    }

    map.once("style.load", apply);
    return () => {
      map.off("style.load", apply);
    };
  }, [mapLoaded, projectionName]);

  useEffect(
    () => () => {
      if (cameraEaseFrameRef.current) {
        cancelAnimationFrame(cameraEaseFrameRef.current);
        cameraEaseFrameRef.current = null;
      }
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
      onMapReadyRef.current?.(null);
    },
    []
  );

  // Recompute clusters/layout when pins or filters change.
  useEffect(() => {
    if (!mapLoaded || !mapRef.current) return;
    recomputeTopology({ animate: hasInitialLayoutRef.current });
  }, [combinedPins, mapLoaded, recomputeTopology]);

  // If the selected pin is hidden inside a "+N" badge at the current zoom, re-run layout
  // (reusing existing clusters) so it immediately surfaces.
  useEffect(() => {
    if (!mapLoaded || !mapRef.current) return;
    if (selectedPinId === null || selectedPinId === undefined) return;
    const isVisible = allNodesRef.current.some((node) => node.pin?.id === selectedPinId);
    if (isVisible) return;
    const existsInData = combinedPins.some((pin) => pin.id === selectedPinId);
    if (!existsInData) return;
    recomputeTopology({ animate: true, reuseClusters: true });
  }, [selectedPinId, combinedPins, mapLoaded, recomputeTopology]);

  // Position the center crosshair and emit the initial unprojected spot.
  useEffect(() => {
    if (!crosshairMode || !mapLoaded) {
      return undefined;
    }
    const map = mapRef.current;
    if (!map) return undefined;

    const rafId = requestAnimationFrame(() => {
      const pt = getCrosshairScreenPoint(map);
      setCrosshairPos((prev) => {
        if (prev && Math.abs(prev.x - pt.x) < 1 && Math.abs(prev.y - pt.y) < 1) {
          return prev;
        }
        return { x: pt.x, y: pt.y };
      });
      const rawLngLat = map.unproject([pt.x, pt.y]);
      const clamped = clampLngLatToBounds(rawLngLat.lng, rawLngLat.lat, LAND_BOUNDS_COORDS);
      onCrosshairLocationChangeRef.current?.({ lat: clamped.lat, lng: clamped.lng });
    });

    return () => cancelAnimationFrame(rafId);
  }, [
    crosshairMode,
    mapLoaded,
    titleCardBounds?.bottom,
    activePanelBounds?.top,
    pinPanelBounds?.top,
    getCrosshairScreenPoint,
  ]);

  // Pending add-pin layer updates.
  useEffect(() => {
    if (!mapLoaded) return;
    const map = mapRef.current;
    if (!map || !map.getSource("pending-pin") || !map.getSource("pending-radius")) return;

    let cancelled = false;
    const updatePendingPin = async () => {
      const pendingSource = map.getSource("pending-pin");
      const radiusSource = map.getSource("pending-radius");
      if (!pendingSource || !radiusSource) return;

      const radiusTarget = pendingLocation || crosshairRadiusLocation;
      if (!radiusTarget) {
        const empty = { type: "FeatureCollection", features: [] };
        pendingSource.setData(empty);
        radiusSource.setData(empty);
        return;
      }

      radiusSource.setData(buildCircleFeatureCollection(radiusTarget, PENDING_RADIUS_FEET));

      if (!pendingLocation) {
        pendingSource.setData({ type: "FeatureCollection", features: [] });
        return;
      }

      const iconToUse = pendingIcon || DEFAULT_EMOJI;
      await ensureEmojiImage(iconToUse);
      if (cancelled) return;

      pendingSource.setData({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: [pendingLocation.lng, pendingLocation.lat],
            },
            properties: {
              iconImageId: emojiId(iconToUse),
            },
          },
        ],
      });
    };

    updatePendingPin();
    return () => {
      cancelled = true;
    };
  }, [pendingLocation, crosshairRadiusLocation, pendingIcon, mapLoaded, ensureEmojiImage]);

  const computePadding = useCallback(() => {
    const map = mapRef.current;
    if (panelPlacement === "bottom") {
      const containerHeight =
        map?.getContainer?.()?.clientHeight ||
        (typeof window !== "undefined"
          ? window.visualViewport?.height || window.innerHeight || 0
          : 0);

      const topPadding = Math.max(0, titleCardBounds?.bottom || 0);
      const targetBounds = pinPanelBounds || activePanelBounds;
      const panelTop = targetBounds?.top;
      const bottomPadding =
        typeof panelTop === "number" ? Math.max(0, containerHeight - panelTop) : 0;

      return {
        top: topPadding,
        bottom: bottomPadding,
        left: 12,
        right: 12,
      };
    }
    if (panelPlacement === "side") {
      const hasLeftPanel = Boolean(activePanelBounds || pinPanelBounds || selectedPinId || enableAddMode);
      if (hasLeftPanel) {
        const panelRight = pinPanelBounds?.right || activePanelBounds?.right;
        const isLandscape = typeof window !== "undefined" && window.innerWidth < 960;
        const fallbackLeft = isLandscape ? 358 : 498;
        const leftPadding = panelRight ? panelRight + 18 : fallbackLeft;

        return {
          top: 18,
          bottom: 18,
          left: leftPadding,
          right: 18,
        };
      }
    }
    return null;
  }, [panelPlacement, pinPanelBounds, activePanelBounds, titleCardBounds, selectedPinId, enableAddMode]);

  useEffect(() => {
    if (!enableAddMode) {
      lastAddFocusLocationRef.current = null;
      lastAddFocusPaddingRef.current = null;
      return;
    }

    if (!mapLoaded || !pendingLocation) return;
    const { lng, lat } = pendingLocation;
    if (typeof lng !== "number" || typeof lat !== "number") return;

    const map = mapRef.current;
    if (!map) return;

    const locationKey = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    const padding = computePadding();
    const paddingKey = padding
      ? `${padding.top},${padding.bottom},${padding.left},${padding.right}`
      : "none";

    if (lastAddFocusLocationRef.current === locationKey && lastAddFocusPaddingRef.current === paddingKey) {
      return;
    }

    const safeCurrentZoom = typeof map.getZoom() === "number" ? map.getZoom() : MAP_CLICK_TARGET_ZOOM;
    const targetZoom = Math.min(
      map.getMaxZoom() || MAX_MAP_ZOOM,
      Math.max(safeCurrentZoom, MAP_CLICK_TARGET_ZOOM)
    );

    requestCameraEase({
      center: [lng, lat],
      zoom: targetZoom,
      padding: padding ? normalizePadding(padding) : undefined,
      duration: smoothDuration(safeCurrentZoom, targetZoom),
      easing: easeInOut,
      force: true,
    });

    lastAddFocusLocationRef.current = locationKey;
    lastAddFocusPaddingRef.current = paddingKey;
  }, [computePadding, enableAddMode, mapLoaded, panelPlacement, pendingLocation, requestCameraEase]);

  useEffect(() => {
    if (selectedPinId === null || selectedPinId === undefined) return;
    setViewedPinIds((prev) => {
      if (prev.has(selectedPinId)) return prev;
      const next = new Set(prev);
      next.add(selectedPinId);
      return next;
    });
  }, [selectedPinId]);

  useEffect(() => {
    if (!mapLoaded) return;
    const map = mapRef.current;
    if (!map) return;

    if (selectedPinId === null || selectedPinId === undefined) {
      lastEasedPinIdRef.current = null;
      snapshottedPinIdRef.current = null;
      justFocusedClusterRef.current = false;
      const shouldRestore = pinCloseRestoreToken !== lastPinCloseRestoreTokenRef.current;
      lastPinCloseRestoreTokenRef.current = pinCloseRestoreToken;

      const prevCamera = previousCameraBeforePinRef.current;
      previousCameraBeforePinRef.current = null;

      if (shouldRestore && prevCamera) {
        requestCameraEase({
          center: prevCamera.center,
          zoom: prevCamera.zoom,
          bearing: prevCamera.bearing,
          padding: ZERO_PADDING,
          duration: smoothDuration(map.getZoom(), prevCamera.zoom),
          easing: easeInOut,
          force: false,
        });
      }
      return;
    }

    lastPinCloseRestoreTokenRef.current = pinCloseRestoreToken;

    // Snapshot the map's view right before easing to each newly selected pin
    // (guarded per selectedPinId so mobile sheet measurement or pin refreshes don't overwrite it).
    if (snapshottedPinIdRef.current !== selectedPinId) {
      const currentPadding = normalizePadding(map.getPadding?.());
      const hasPadding =
        currentPadding.top !== 0 ||
        currentPadding.bottom !== 0 ||
        currentPadding.left !== 0 ||
        currentPadding.right !== 0;
      let snapCenter = map.getCenter();
      if (hasPadding) {
        const container = map.getContainer?.();
        if (container && container.clientWidth > 0 && container.clientHeight > 0) {
          const unproj = map.unproject([
            container.clientWidth / 2,
            container.clientHeight / 2,
          ]);
          if (unproj && Number.isFinite(unproj.lng) && Number.isFinite(unproj.lat)) {
            snapCenter = unproj;
          }
        }
      }
      previousCameraBeforePinRef.current = {
        center: [snapCenter.lng, snapCenter.lat],
        zoom: map.getZoom(),
        bearing: typeof map.getBearing === "function" ? map.getBearing() : 0,
      };
      snapshottedPinIdRef.current = selectedPinId;
    }

    const isMobile = panelPlacement === "bottom";
    const padding = computePadding();
    if (isMobile && (!pinPanelBounds || !padding || padding.bottom === 0)) {
      return;
    }

    if (lastEasedPinIdRef.current === selectedPinId) return;

    const selectedPin = combinedPins.find((pin) => pin.id === selectedPinId);
    if (!selectedPin || typeof selectedPin.lng !== "number" || typeof selectedPin.lat !== "number") {
      return;
    }

    const currentZoom = map.getZoom();
    const maxZoom = map.getMaxZoom() || MAX_MAP_ZOOM;
    const pinCluster = clustersRef.current.find((cluster) =>
      cluster?.pins?.some((pin) => pin.id === selectedPinId)
    );
    const isInCluster = Boolean(pinCluster && pinCluster.pins.length > 1);

    lastEasedPinIdRef.current = selectedPinId;

    if (isInCluster) {
      const margin = isMobile ? CLUSTER_FIT_MARGIN_MOBILE_PX : CLUSTER_FIT_MARGIN_DESKTOP_PX;
      const fallbackCenter = pinCluster.denseLngLat || pinCluster.anchorLngLat || [selectedPin.lng, selectedPin.lat];
      const fit = fitBoundsMercator(map, pinCluster.bounds, padding, {
        margin,
        maxZoom: Math.min(maxZoom, CITY_OVERVIEW_ZOOM),
        fallbackCenter,
      });
      const targetZoom = Math.min(maxZoom, Math.max(currentZoom, fit.zoom));
      justFocusedClusterRef.current = true;
      requestCameraEase({
        center: fit.center || fallbackCenter,
        zoom: targetZoom,
        padding: padding ? normalizePadding(padding) : undefined,
        duration: smoothDuration(currentZoom, targetZoom),
        easing: easeInOut,
        force: false,
      });
      return;
    }

    const pinDestination = [selectedPin.lng, selectedPin.lat];
    const browsingAfterCluster =
      justFocusedClusterRef.current && isPointInViewport(map, pinDestination);

    // After zooming into a cluster (or when already at city-level), clicking an individual
    // pin on screen keeps the zoom steady and only pans gently if needed to keep it clear of the panel.
    if (browsingAfterCluster || currentZoom >= CITY_OVERVIEW_ZOOM - 0.05) {
      if (isPointComfortablyVisible(map, pinDestination, padding)) {
        return;
      }
      requestCameraEase({
        center: pinDestination,
        zoom: currentZoom,
        padding: padding ? normalizePadding(padding) : undefined,
        duration: 380,
        easing: easeInOut,
        force: false,
      });
      return;
    }

    justFocusedClusterRef.current = false;
    const targetZoom = Math.min(maxZoom, Math.max(currentZoom, CITY_OVERVIEW_ZOOM));
    requestCameraEase({
      center: pinDestination,
      zoom: targetZoom,
      padding: padding ? normalizePadding(padding) : undefined,
      duration: smoothDuration(currentZoom, targetZoom),
      easing: easeInOut,
      force: false,
    });
  }, [
    combinedPins,
    computePadding,
    mapLoaded,
    panelPlacement,
    pinCloseRestoreToken,
    pinPanelBounds,
    requestCameraEase,
    selectedPinId,
  ]);

  // Drag-vs-click guard so starting a drag on top of a pin/cluster pans the map smoothly.
  const handleNodePointerDown = useCallback((event) => {
    pointerDownRef.current = {
      active: true,
      x: event.clientX,
      y: event.clientY,
      dragged: false,
    };
  }, []);

  useEffect(() => {
    const handlePointerMove = (event) => {
      const st = pointerDownRef.current;
      if (!st.active || st.dragged) return;
      if (Math.hypot(event.clientX - st.x, event.clientY - st.y) > DRAG_THRESHOLD_PX) {
        st.dragged = true;
        setHoveredNodeKey(null);
      }
    };
    const handlePointerEnd = () => {
      pointerDownRef.current.active = false;
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerEnd, { passive: true });
    window.addEventListener("pointercancel", handlePointerEnd, { passive: true });
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerEnd);
      window.removeEventListener("pointercancel", handlePointerEnd);
    };
  }, []);

  const handleNodePointerEnter = useCallback((event, nodeKey) => {
    if (event.pointerType === "touch") return;
    if (pointerDownRef.current.dragged) return;
    setHoveredNodeKey(nodeKey);
  }, []);

  const handleNodePointerLeave = useCallback((nodeKey) => {
    setHoveredNodeKey((prev) => (prev === nodeKey ? null : prev));
  }, []);

  const handleNodeFocus = useCallback((event, nodeKey) => {
    try {
      if (event.currentTarget?.matches?.(":focus-visible")) {
        setFocusedNodeKey(nodeKey);
      }
    } catch {
      // ignore selector issues in older environments
    }
  }, []);

  const handleNodeBlur = useCallback((nodeKey) => {
    setFocusedNodeKey((prev) => (prev === nodeKey ? null : prev));
  }, []);

  const handleNodeClick = useCallback(
    (event, node) => {
      event.stopPropagation();
      event.preventDefault();
      if (pointerDownRef.current.dragged) {
        pointerDownRef.current.dragged = false;
        return;
      }
      if (node.isExiting || enableAddModeRef.current) return;

      setHoveredNodeKey(null);
      setFocusedNodeKey(null);

      const map = mapRef.current;
      if (!map) return;

      const basePadding = normalizePadding(computePadding());

      if (node.category === "pending") {
        const destination =
          typeof node.pin?.lng === "number" && typeof node.pin?.lat === "number"
            ? [node.pin.lng, node.pin.lat]
            : null;
        if (destination) {
          const currentZoom = map.getZoom();
          const targetZoom = Math.min(
            map.getMaxZoom() || MAX_MAP_ZOOM,
            Math.max(currentZoom, CITY_OVERVIEW_ZOOM)
          );
          map.easeTo({
            center: destination,
            zoom: targetZoom,
            padding: basePadding,
            duration: smoothDuration(currentZoom, targetZoom),
            easing: easeInOut,
          });
        }
        return;
      }

      if (node.isBadge) {
        const currentZoom = map.getZoom();
        const maxZoom = map.getMaxZoom() || MAX_MAP_ZOOM;
        const bounds = node.memberBounds;
        const fallbackCenter = node.focusCenter || node.anchorLngLat;
        const isMobile = panelPlacement === "bottom";
        let destination = fallbackCenter;
        let targetZoom;

        if (hasBoundsSpan(bounds)) {
          const fit = fitBoundsMercator(map, bounds, basePadding, {
            margin: isMobile ? CLUSTER_FIT_MARGIN_MOBILE_PX : CLUSTER_FIT_MARGIN_DESKTOP_PX,
            maxZoom: Math.min(maxZoom, Math.max(currentZoom + 3.5, CITY_OVERVIEW_ZOOM)),
            fallbackCenter,
          });
          destination = fit.center || fallbackCenter;
          targetZoom = Math.min(maxZoom, Math.max(fit.zoom, currentZoom + 1.8));
        } else {
          targetZoom = Math.min(maxZoom, Math.max(currentZoom + 2.2, CITY_OVERVIEW_ZOOM));
        }

        map.easeTo({
          center: destination,
          zoom: targetZoom,
          padding: basePadding,
          duration: smoothDuration(currentZoom, targetZoom),
          easing: easeInOut,
        });
        return;
      }

      if (node.pin && onPinSelectRef.current) {
        onPinSelectRef.current(node.pin);
      }
    },
    [computePadding, panelPlacement]
  );

  const registerPinEl = useCallback((key, el) => {
    const map = pinElMapRef.current;
    if (el) {
      if (map.get(key) !== el) {
        lastStyleCacheRef.current.delete(key);
      }
      map.set(key, el);
    } else {
      map.delete(key);
    }
  }, []);

  const registerLabelEl = useCallback((key, el) => {
    const map = labelElMapRef.current;
    if (el) {
      if (map.get(key) !== el) {
        lastStyleCacheRef.current.delete(key);
      }
      map.set(key, el);
    } else {
      map.delete(key);
    }
  }, []);

  const renderNodeButton = (node, isExiting) => {
    const isSelected =
      !isExiting &&
      !node.isBadge &&
      selectedPinId !== null &&
      selectedPinId !== undefined &&
      node.pin?.id === selectedPinId;
    const bounceKey = !isExiting && !node.isBadge ? pinBounceKey(node.pin) : null;
    const isBouncing = bounceKey !== null && bounceKey !== undefined && activeBounces.has(bounceKey);
    const isRecent =
      bounceKey !== null && bounceKey !== undefined && recentApprovedKeySet.has(bounceKey);

    const className = [
      "pin-node",
      node.isBadge ? "cluster-badge" : "",
      node.category === "pending" ? "pending" : "",
      isSelected ? "selected" : "",
      node.clusterSize > 1 ? "cluster-member" : "",
      isRecent ? "recent" : "",
      isBouncing ? "is-bouncing" : "",
      isExiting ? "is-exiting" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const badgeText = node.badgeText || "";
    const badgeCountClass =
      badgeText.length >= 4 ? "pin-badge-count compact" : "pin-badge-count";

    return (
      <button
        key={node.key}
        ref={(el) => registerPinEl(node.key, el)}
        type="button"
        className={className}
        tabIndex={isExiting ? -1 : 0}
        aria-hidden={isExiting ? true : undefined}
        onPointerDown={isExiting ? undefined : handleNodePointerDown}
        onPointerEnter={
          isExiting ? undefined : (event) => handleNodePointerEnter(event, node.key)
        }
        onPointerLeave={isExiting ? undefined : () => handleNodePointerLeave(node.key)}
        onFocus={isExiting ? undefined : (event) => handleNodeFocus(event, node.key)}
        onBlur={isExiting ? undefined : () => handleNodeBlur(node.key)}
        onClick={isExiting ? undefined : (event) => handleNodeClick(event, node)}
        title={
          node.category === "pending" && visibleStaticLabelPinKeys.has(node.key)
            ? "Pending moderation review"
            : undefined
        }
        aria-label={
          node.isBadge
            ? node.cityTitle
              ? `${node.cityTitle}, ${node.clusterSize} pins — zoom in`
              : `${node.clusterSize} pins — zoom in`
            : node.category === "pending"
              ? "Pending pin awaiting moderation"
              : node.labelText || "Map pin"
        }
      >
        <span className="pin-circle">
          {node.isBadge ? (
            <span className={badgeCountClass} aria-hidden>
              {badgeText}
            </span>
          ) : (
            <span className="pin-emoji" aria-hidden>
              {node.icon || DEFAULT_EMOJI}
            </span>
          )}
        </span>
      </button>
    );
  };

  const overlayContent = (
    <div ref={overlayElRef} className={`pin-overlay${enableAddMode ? " is-add-mode" : ""}`}>
      {exitingNodes.map((node) => renderNodeButton(node, true))}
      {mountedNodes.map((node) => renderNodeButton(node, false))}
      {mountedLabels.map((label) => {
        const className = [
          "pin-label",
          label.category === "pending" ? "pending" : "",
          label.side === "left" ? "left" : "right",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <div
            key={label.key}
            ref={(el) => registerLabelEl(label.key, el)}
            className={className}
            style={{
              width: `${label.width}px`,
              height: `${label.height}px`,
              textAlign: label.side === "left" ? "right" : "left",
            }}
            aria-hidden
          >
            <span className="pin-label-line primary">{label.lines[0]}</span>
            {label.lines[1] && (
              <span className="pin-label-line secondary">{label.lines[1]}</span>
            )}
          </div>
        );
      })}
      {activeHoverNode && activeHoverContent && (
        <div
          ref={hoverLabelElRef}
          className={[
            "pin-hover-label",
            activeHoverContent.isCluster ? "is-cluster" : "",
            activeHoverContent.isPending ? "is-pending" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          aria-hidden
        >
          <div key={activeHoverNode.key} className="pin-hover-label-card">
            <span className="pin-hover-label-line primary">
              {activeHoverContent.primary}
            </span>
            {activeHoverContent.secondary && (
              <span className="pin-hover-label-line secondary">
                {activeHoverContent.secondary}
              </span>
            )}
          </div>
        </div>
      )}
      {crosshairMode && crosshairPos && (
        <div
          className={`map-crosshair ${isCrosshairMoving ? "is-moving" : ""}`}
          style={{ left: `${crosshairPos.x}px`, top: `${crosshairPos.y}px` }}
          aria-hidden="true"
        >
          <div className="map-crosshair-pin">
            <span className="map-crosshair-emoji">{crosshairIcon || "📍"}</span>
          </div>
          <div className="map-crosshair-shadow" />
          <div className="map-crosshair-dot" />
        </div>
      )}
    </div>
  );

  if (!styleUrlMemo) {
    return (
      <div className="map-placeholder">
        <div>
          <h2>Map style missing</h2>
          <p style={{ marginTop: "0.5rem", maxWidth: 480 }}>
            Set <code>VITE_PROTOMAPS_KEY</code> (or <code>VITE_PROTOMAPS_STYLE_URL</code>)
            in your <code>.env</code> file to load the hosted Protomaps basemap.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="map-wrapper">
      {!mapLoaded && !mapError && <div className="map-banner">Loading map tiles...</div>}
      {mapError && (
        <div className="map-banner error">
          <span>{mapError}</span>
          <span style={{ fontWeight: 500 }}>Check your style URL or network.</span>
        </div>
      )}
      <div ref={mapContainerRef} className="map-container" />
      {overlayHost ? createPortal(overlayContent, overlayHost) : null}
    </div>
  );
}

const protomapsKey = import.meta.env.VITE_PROTOMAPS_KEY || import.meta.env.VITE_PROTOMAPS_API_KEY;
const maptilerLightStyle = import.meta.env.VITE_MAPTILER_STYLE_URL || null;
const maptilerDarkStyle = import.meta.env.VITE_MAPTILER_DARK_STYLE_URL || maptilerLightStyle || null;

const STYLE_URLS = {
  light:
    import.meta.env.VITE_PROTOMAPS_STYLE_URL ||
    (protomapsKey ? `https://api.protomaps.com/styles/v5/light/en.json?key=${protomapsKey}` : null),
  dark:
    import.meta.env.VITE_PROTOMAPS_DARK_STYLE_URL ||
    (protomapsKey ? `https://api.protomaps.com/styles/v5/dark/en.json?key=${protomapsKey}` : null),
};

const STYLE_CANDIDATES = {
  light: [STYLE_URLS.light, maptilerLightStyle].filter(Boolean),
  dark: [STYLE_URLS.dark, maptilerDarkStyle].filter(Boolean),
};

export default MapView;
