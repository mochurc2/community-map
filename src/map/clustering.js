import {
  CLUSTER_ZOOM_STEP,
  CLUSTER_ZOOM_HYSTERESIS,
  CLUSTER_ZOOM_TIERS,
  GLOBE_CLUSTER_MAX_ZOOM,
  GLOBE_CLUSTER_ZOOM_TIERS,
} from "../mapConstants.js";

const MERCATOR_BASE_TILE_SIZE = 512;
const MAX_MERCATOR_LAT = 85.05112878;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const roundBucket = (value) => Math.round(value * 100) / 100;

/**
 * Quantize a continuous map zoom level into a floor-aligned discrete cluster bucket
 * with hysteresis. Floor alignment guarantees liveZoom is almost always >= layoutZoom
 * (so clusters gently open on zoom-in and compress by at most ~2.1% before snapping
 * down on zoom-out, keeping internal pin spacing 100% constant with zero overlaps).
 */
export const quantizeZoom = (zoom, currentBucket = null, minZoom = 2, maxZoom = 17) => {
  const safeZoom = Number.isFinite(zoom) ? clamp(zoom, minZoom, maxZoom) : minZoom;
  const floorBucket = roundBucket(
    clamp(
      minZoom + Math.floor((safeZoom - minZoom + 1e-9) / CLUSTER_ZOOM_STEP) * CLUSTER_ZOOM_STEP,
      minZoom,
      maxZoom
    )
  );

  if (currentBucket === null || currentBucket === undefined || !Number.isFinite(currentBucket)) {
    return floorBucket;
  }

  const cur = roundBucket(clamp(currentBucket, minZoom, maxZoom));
  if (
    safeZoom >= cur - CLUSTER_ZOOM_HYSTERESIS &&
    safeZoom < cur + CLUSTER_ZOOM_STEP + CLUSTER_ZOOM_HYSTERESIS
  ) {
    return cur;
  }

  return floorBucket;
};

/**
 * Return the zoom tier configuration for the given quantized zoom bucket and projection.
 */
export const getZoomTier = (zoomBucket, projection = "mercator") => {
  const z = Number.isFinite(zoomBucket) ? zoomBucket : 0;
  const tiers =
    projection === "globe" && z < GLOBE_CLUSTER_MAX_ZOOM
      ? GLOBE_CLUSTER_ZOOM_TIERS
      : CLUSTER_ZOOM_TIERS;
  for (let i = 0; i < tiers.length; i += 1) {
    if (z < tiers[i].maxZoom) {
      return tiers[i];
    }
  }
  return tiers[tiers.length - 1];
};

/**
 * Project [lng, lat] to 512px-base Web Mercator world pixel coordinates.
 */
export const projectToWorldPx = (lng, lat, worldSize) => {
  const clampedLat = clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const wx = ((lng + 180) / 360) * worldSize;
  const sinLat = Math.sin(clampedLat * DEG_TO_RAD);
  const wy = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
  return { wx, wy };
};

/**
 * Unproject 512px-base Web Mercator world pixel coordinates back to [lng, lat].
 */
export const unprojectFromWorldPx = (wx, wy, worldSize) => {
  const lng = (wx / worldSize) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * wy) / worldSize;
  const lat = RAD_TO_DEG * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  return [lng, lat];
};

/**
 * Convert [lng, lat] to a 3D unit vector on the sphere.
 */
export const lngLatToUnitVec = (lng, lat) => {
  const phi = lat * DEG_TO_RAD;
  const lambda = lng * DEG_TO_RAD;
  const cosPhi = Math.cos(phi);
  return {
    ux: cosPhi * Math.cos(lambda),
    uy: cosPhi * Math.sin(lambda),
    uz: Math.sin(phi),
  };
};

/**
 * Convert a 3D vector back to [lng, lat] (normalizing if needed).
 */
export const unitVecToLngLat = (ux, uy, uz) => {
  const len = Math.hypot(ux, uy, uz);
  if (len <= 1e-12) return [0, 0];
  const nx = ux / len;
  const ny = uy / len;
  const nz = clamp(uz / len, -1, 1);
  const lat = Math.asin(nz) * RAD_TO_DEG;
  const lng = Math.atan2(ny, nx) * RAD_TO_DEG;
  return [lng, lat];
};

const comparePinsDeterministic = (a, b) => {
  const aApproved = a.__kind === "pending" ? 1 : 0;
  const bApproved = b.__kind === "pending" ? 1 : 0;
  if (aApproved !== bApproved) return aApproved - bApproved;
  const aKey = String(a.__key ?? "");
  const bKey = String(b.__key ?? "");
  if (aKey < bKey) return -1;
  if (aKey > bKey) return 1;
  return 0;
};

const cellKey2D = (gx, gy) => `${gx},${gy}`;
const cellKey3D = (gx, gy, gz) => `${gx},${gy},${gz}`;

/**
 * Build deterministic, pan-invariant bounded-radius clusters for a quantized zoom bucket.
 *
 * Uses density-seeded greedy grouping followed by 1-pass bounded Voronoi refinement
 * so populated corridors never single-linkage chain into continental mega-clusters.
 */
export const buildDeterministicClusters = (pins, zoomBucket, projection = "mercator") => {
  const safeZoom = roundBucket(Number.isFinite(zoomBucket) ? zoomBucket : 3.2);
  const useSphere = projection === "globe" && safeZoom < GLOBE_CLUSTER_MAX_ZOOM;
  const tier = getZoomTier(safeZoom, projection);
  const worldSize = MERCATOR_BASE_TILE_SIZE * Math.pow(2, safeZoom);
  const globeRadiusPx = worldSize / (2 * Math.PI);
  const radiusPx = tier.radiusPx;
  const radiusSq = radiusPx * radiusPx;
  const chordR = radiusPx / globeRadiusPx;
  const chordRSq = chordR * chordR;

  const items = [];
  for (let i = 0; i < (pins?.length || 0); i += 1) {
    const pin = pins[i];
    if (!pin || typeof pin.lat !== "number" || typeof pin.lng !== "number") continue;
    if (!Number.isFinite(pin.lat) || !Number.isFinite(pin.lng)) continue;
    if (useSphere) {
      const { ux, uy, uz } = lngLatToUnitVec(pin.lng, pin.lat);
      items.push({ pin, ux, uy, uz, density: 0, clusterIdx: -1 });
    } else {
      const { wx, wy } = projectToWorldPx(pin.lng, pin.lat, worldSize);
      items.push({ pin, wx, wy, density: 0, clusterIdx: -1 });
    }
  }

  const n = items.length;
  if (n === 0) return [];

  // Build spatial hash grid for neighbor density counting and greedy claiming.
  const grid = new Map();
  const cellSize = useSphere ? chordR : radiusPx;

  for (let i = 0; i < n; i += 1) {
    const item = items[i];
    const key = useSphere
      ? cellKey3D(
          Math.floor(item.ux / cellSize),
          Math.floor(item.uy / cellSize),
          Math.floor(item.uz / cellSize)
        )
      : cellKey2D(Math.floor(item.wx / cellSize), Math.floor(item.wy / cellSize));
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }

  const getNeighborsWithin = (idx, maxDistSq) => {
    const item = items[idx];
    const result = [];
    if (useSphere) {
      const gx = Math.floor(item.ux / cellSize);
      const gy = Math.floor(item.uy / cellSize);
      const gz = Math.floor(item.uz / cellSize);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            const bucket = grid.get(cellKey3D(gx + dx, gy + dy, gz + dz));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const otherIdx = bucket[k];
              if (otherIdx === idx) continue;
              const other = items[otherIdx];
              const dSq =
                (item.ux - other.ux) ** 2 +
                (item.uy - other.uy) ** 2 +
                (item.uz - other.uz) ** 2;
              if (dSq <= maxDistSq) {
                result.push(otherIdx);
              }
            }
          }
        }
      }
    } else {
      const gx = Math.floor(item.wx / cellSize);
      const gy = Math.floor(item.wy / cellSize);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const bucket = grid.get(cellKey2D(gx + dx, gy + dy));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 1) {
            const otherIdx = bucket[k];
            if (otherIdx === idx) continue;
            const other = items[otherIdx];
            const dSq = (item.wx - other.wx) ** 2 + (item.wy - other.wy) ** 2;
            if (dSq <= maxDistSq) {
              result.push(otherIdx);
            }
          }
        }
      }
    }
    return result;
  };

  // Compute local neighbor density for every pin.
  const thresholdSq = useSphere ? chordRSq : radiusSq;
  const neighborCache = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const neighbors = getNeighborsWithin(i, thresholdSq);
    neighborCache[i] = neighbors;
    items[i].density = neighbors.length;
  }

  // Deterministic seed order: highest density -> approved before pending -> key asc.
  const sortedIndices = Array.from({ length: n }, (_, i) => i).sort((ia, ib) => {
    const a = items[ia];
    const b = items[ib];
    if (b.density !== a.density) return b.density - a.density;
    return comparePinsDeterministic(a.pin, b.pin);
  });

  // Density-seeded greedy pass.
  const initialClusters = [];
  for (let s = 0; s < n; s += 1) {
    const seedIdx = sortedIndices[s];
    if (items[seedIdx].clusterIdx !== -1) continue;
    const cIdx = initialClusters.length;
    const members = [seedIdx];
    items[seedIdx].clusterIdx = cIdx;

    const neighbors = neighborCache[seedIdx];
    for (let k = 0; k < neighbors.length; k += 1) {
      const otherIdx = neighbors[k];
      if (items[otherIdx].clusterIdx === -1) {
        items[otherIdx].clusterIdx = cIdx;
        members.push(otherIdx);
      }
    }

    initialClusters.push({
      seedIdx,
      seedKey: String(items[seedIdx].pin.__key ?? ""),
      members,
    });
  }

  // Compute initial centroids for multi-pin clusters and prepare 1-pass Voronoi refinement.
  const centerCellSize = useSphere ? chordR * 1.2 : radiusPx * 1.2;
  const maxRefDist = useSphere ? chordR * 1.15 : radiusPx * 1.15;
  const maxRefDistSq = maxRefDist * maxRefDist;
  const centerGrid = new Map();
  const clusterCenters = new Array(initialClusters.length);

  for (let cIdx = 0; cIdx < initialClusters.length; cIdx += 1) {
    const cluster = initialClusters[cIdx];
    const members = cluster.members;
    if (useSphere) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = 0; k < members.length; k += 1) {
        const it = items[members[k]];
        sx += it.ux;
        sy += it.uy;
        sz += it.uz;
      }
      const len = Math.hypot(sx, sy, sz) || 1;
      const center = { ux: sx / len, uy: sy / len, uz: sz / len, seedKey: cluster.seedKey };
      clusterCenters[cIdx] = center;
      if (members.length > 1) {
        const key = cellKey3D(
          Math.floor(center.ux / centerCellSize),
          Math.floor(center.uy / centerCellSize),
          Math.floor(center.uz / centerCellSize)
        );
        let bucket = centerGrid.get(key);
        if (!bucket) {
          bucket = [];
          centerGrid.set(key, bucket);
        }
        bucket.push(cIdx);
      }
    } else {
      let sx = 0;
      let sy = 0;
      for (let k = 0; k < members.length; k += 1) {
        const it = items[members[k]];
        sx += it.wx;
        sy += it.wy;
      }
      const center = {
        wx: sx / members.length,
        wy: sy / members.length,
        seedKey: cluster.seedKey,
      };
      clusterCenters[cIdx] = center;
      if (members.length > 1) {
        const key = cellKey2D(
          Math.floor(center.wx / centerCellSize),
          Math.floor(center.wy / centerCellSize)
        );
        let bucket = centerGrid.get(key);
        if (!bucket) {
          bucket = [];
          centerGrid.set(key, bucket);
        }
        bucket.push(cIdx);
      }
    }
  }

  // 1-pass bounded Voronoi refinement.
  const refinedMembers = initialClusters.map(() => []);
  for (let i = 0; i < n; i += 1) {
    const item = items[i];
    const currentCIdx = item.clusterIdx;
    const isAlreadyClustered = initialClusters[currentCIdx].members.length > 1;
    let bestCIdx = currentCIdx;
    let bestDistSq = Infinity;
    let bestSeedKey = clusterCenters[currentCIdx].seedKey;

    if (isAlreadyClustered) {
      const cc = clusterCenters[currentCIdx];
      bestDistSq = useSphere
        ? (item.ux - cc.ux) ** 2 + (item.uy - cc.uy) ** 2 + (item.uz - cc.uz) ** 2
        : (item.wx - cc.wx) ** 2 + (item.wy - cc.wy) ** 2;
    }

    if (useSphere) {
      const gx = Math.floor(item.ux / centerCellSize);
      const gy = Math.floor(item.uy / centerCellSize);
      const gz = Math.floor(item.uz / centerCellSize);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            const bucket = centerGrid.get(cellKey3D(gx + dx, gy + dy, gz + dz));
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const candIdx = bucket[k];
              const cc = clusterCenters[candIdx];
              const dSq =
                (item.ux - cc.ux) ** 2 + (item.uy - cc.uy) ** 2 + (item.uz - cc.uz) ** 2;
              const limitSq = isAlreadyClustered ? maxRefDistSq : chordRSq;
              if (dSq > limitSq) continue;
              if (
                dSq < bestDistSq - 1e-12 ||
                (Math.abs(dSq - bestDistSq) <= 1e-12 && cc.seedKey < bestSeedKey)
              ) {
                bestDistSq = dSq;
                bestCIdx = candIdx;
                bestSeedKey = cc.seedKey;
              }
            }
          }
        }
      }
    } else {
      const gx = Math.floor(item.wx / centerCellSize);
      const gy = Math.floor(item.wy / centerCellSize);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const bucket = centerGrid.get(cellKey2D(gx + dx, gy + dy));
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 1) {
            const candIdx = bucket[k];
            const cc = clusterCenters[candIdx];
            const dSq = (item.wx - cc.wx) ** 2 + (item.wy - cc.wy) ** 2;
            const limitSq = isAlreadyClustered ? maxRefDistSq : radiusSq;
            if (dSq > limitSq) continue;
            if (
              dSq < bestDistSq - 1e-9 ||
              (Math.abs(dSq - bestDistSq) <= 1e-9 && cc.seedKey < bestSeedKey)
            ) {
              bestDistSq = dSq;
              bestCIdx = candIdx;
              bestSeedKey = cc.seedKey;
            }
          }
        }
      }
    }

    refinedMembers[bestCIdx].push(i);
  }

  // Build final surviving clusters.
  const clusters = [];
  for (let cIdx = 0; cIdx < refinedMembers.length; cIdx += 1) {
    const memberIndices = refinedMembers[cIdx];
    if (memberIndices.length === 0) continue;

    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    let denseItem = items[memberIndices[0]];
    const memberPins = new Array(memberIndices.length);

    let sx = 0;
    let sy = 0;
    let sz = 0;

    for (let k = 0; k < memberIndices.length; k += 1) {
      const it = items[memberIndices[k]];
      const p = it.pin;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;

      if (
        it.density > denseItem.density ||
        (it.density === denseItem.density && comparePinsDeterministic(p, denseItem.pin) < 0)
      ) {
        denseItem = it;
      }

      if (useSphere) {
        sx += it.ux;
        sy += it.uy;
        sz += it.uz;
        memberPins[k] = { ...p, ux: it.ux, uy: it.uy, uz: it.uz };
      } else {
        sx += it.wx;
        sy += it.wy;
        memberPins[k] = { ...p, wx: it.wx, wy: it.wy };
      }
    }

    const seedPinKey = String(denseItem.pin.__key ?? "");
    const denseLngLat = [denseItem.pin.lng, denseItem.pin.lat];

    if (useSphere) {
      const len = Math.hypot(sx, sy, sz) || 1;
      const ux = sx / len;
      const uy = sy / len;
      const uz = sz / len;
      const anchorLngLat =
        memberIndices.length === 1
          ? [denseItem.pin.lng, denseItem.pin.lat]
          : unitVecToLngLat(ux, uy, uz);
      clusters.push({
        seedPinKey,
        ux,
        uy,
        uz,
        anchorLngLat,
        denseLngLat,
        bounds: [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        pins: memberPins,
        useSphere: true,
        worldSize,
        globeRadiusPx,
        tier,
      });
    } else {
      const cx = sx / memberIndices.length;
      const cy = sy / memberIndices.length;
      const anchorLngLat =
        memberIndices.length === 1
          ? [denseItem.pin.lng, denseItem.pin.lat]
          : unprojectFromWorldPx(cx, cy, worldSize);
      clusters.push({
        seedPinKey,
        cx,
        cy,
        anchorLngLat,
        denseLngLat,
        bounds: [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        pins: memberPins,
        useSphere: false,
        worldSize,
        globeRadiusPx,
        tier,
      });
    }
  }

  return clusters;
};
