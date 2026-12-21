import { PIN_DIAMETER } from "../mapConstants.js";
import {
  projectToWorldPx,
  unprojectFromWorldPx,
  lngLatToUnitVec,
  unitVecToLngLat,
} from "./clustering.js";
import { resolveClusterCityLabel } from "./clusterCity.js";

const SQRT3 = Math.sqrt(3);
const NUM_SECTORS = 6;
const STICKY_MAX_ANGLE_DIFF = Math.PI * 0.58;
const SPHERE_ANCHOR_SCALE = 1.05;

const AXIAL_DIRECTIONS = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

class UnionFind {
  constructor(size) {
    this.parent = Array.from({ length: size }, (_, i) => i);
    this.rank = new Uint8Array(size);
  }

  find(x) {
    let root = x;
    while (this.parent[root] !== root) {
      root = this.parent[root];
    }
    let curr = x;
    while (this.parent[curr] !== root) {
      const next = this.parent[curr];
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  union(a, b) {
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA === rootB) return false;
    if (this.rank[rootA] < this.rank[rootB]) {
      this.parent[rootA] = rootB;
    } else if (this.rank[rootA] > this.rank[rootB]) {
      this.parent[rootB] = rootA;
    } else {
      this.parent[rootB] = rootA;
      this.rank[rootA] += 1;
    }
    return true;
  }
}

export const axialToPixel = (q, r, hexSize) => ({
  x: hexSize * SQRT3 * (q + r / 2),
  y: hexSize * 1.5 * r,
});

export const pixelToAxialRound = (x, y, hexSize) => {
  const fq = ((SQRT3 / 3) * x - (1 / 3) * y) / hexSize;
  const fr = ((2 / 3) * y) / hexSize;
  const fs = -fq - fr;

  let rq = Math.round(fq);
  let rr = Math.round(fr);
  const rs = Math.round(fs);

  const qDiff = Math.abs(rq - fq);
  const rDiff = Math.abs(rr - fr);
  const sDiff = Math.abs(rs - fs);

  if (qDiff > rDiff && qDiff > sDiff) {
    rq = -rr - rs;
  } else if (rDiff > sDiff) {
    rr = -rq - rs;
  }

  return { q: rq, r: rr };
};

export const hexDistance = (q1, r1, q2, r2) => {
  const dq = q1 - q2;
  const dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dq + dr) + Math.abs(dr)) / 2;
};

export const getRingCoords = (ring) => {
  if (ring <= 0) return [{ q: 0, r: 0 }];
  const coords = [];
  let q = -ring;
  let r = ring;
  for (let side = 0; side < 6; side += 1) {
    const [dq, dr] = AXIAL_DIRECTIONS[side];
    for (let step = 0; step < ring; step += 1) {
      coords.push({ q, r });
      q += dq;
      r += dr;
    }
  }
  return coords;
};

const minRingForSlots = (slots) => {
  if (slots <= 1) return 0;
  let ring = 1;
  while (1 + 3 * ring * (ring + 1) < slots) {
    ring += 1;
  }
  return ring;
};

export const formatBadgeCount = (count, isOverflow = true) => {
  let label;
  if (count >= 10000) {
    label = `${Math.round(count / 1000)}k`;
  } else if (count >= 1000) {
    const rounded = (count / 1000).toFixed(1).replace(/\.0$/, "");
    label = `${rounded}k`;
  } else {
    label = String(count);
  }
  return isOverflow ? `+${label}` : label;
};

const cellKey = (q, r) => `${q},${r}`;

const buildTangentBasis = (gx, gy, gz) => {
  const refX = Math.abs(gz) > 0.98 ? 1 : 0;
  const refY = 0;
  const refZ = Math.abs(gz) > 0.98 ? 0 : 1;

  // east = normalize(ref × G)
  let ex = refY * gz - refZ * gy;
  let ey = refZ * gx - refX * gz;
  let ez = refX * gy - refY * gx;
  const eLen = Math.hypot(ex, ey, ez) || 1;
  ex /= eLen;
  ey /= eLen;
  ez /= eLen;

  // north = G × east
  let nx = gy * ez - gz * ey;
  let ny = gz * ex - gx * ez;
  let nz = gx * ey - gy * ex;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  return { gx, gy, gz, ex, ey, ez, nx, ny, nz };
};

const expMapToLngLat = (basis, lx, ly, globeRadiusPx) => {
  const dist = Math.hypot(lx, ly);
  if (dist < 1e-9) return unitVecToLngLat(basis.gx, basis.gy, basis.gz);
  const theta = dist / globeRadiusPx;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const dirX = lx / dist;
  const dirY = ly / dist;
  const tx = dirX * basis.ex - dirY * basis.nx;
  const ty = dirX * basis.ey - dirY * basis.ny;
  const tz = dirX * basis.ez - dirY * basis.nz;
  return unitVecToLngLat(
    basis.gx * cosT + tx * sinT,
    basis.gy * cosT + ty * sinT,
    basis.gz * cosT + tz * sinT
  );
};

// Parallel-transport a 2D tangent offset (dx, dy) (screen-Y down) from the
// group tangent basis `basis` along the geodesic to `anchorVec`, then express
// it in `anchorBasis` (local East, -local North). Eliminates meridian-convergence
// rotation between adjacent spherical clusters without adding a forced moat.
const parallelTransportOffset = (basis, anchorVec, anchorBasis, dx, dy) => {
  const vx = dx * basis.ex - dy * basis.nx;
  const vy = dx * basis.ey - dy * basis.ny;
  const vz = dx * basis.ez - dy * basis.nz;
  const gDotA =
    basis.gx * anchorVec.ux + basis.gy * anchorVec.uy + basis.gz * anchorVec.uz;
  const denom = 1 + gDotA;
  let px = vx;
  let py = vy;
  let pz = vz;
  if (denom > 1e-6) {
    const k =
      (vx * anchorVec.ux + vy * anchorVec.uy + vz * anchorVec.uz) / denom;
    px = vx - k * (basis.gx + anchorVec.ux);
    py = vy - k * (basis.gy + anchorVec.uy);
    pz = vz - k * (basis.gz + anchorVec.uz);
  }
  return {
    dx: px * anchorBasis.ex + py * anchorBasis.ey + pz * anchorBasis.ez,
    dy: -(px * anchorBasis.nx + py * anchorBasis.ny + pz * anchorBasis.nz),
  };
};

const wrapAngleDiff = (a, b) => {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
};

const defaultFormatLabel = (pin) => {
  if (pin.labelText) return pin.labelText;
  if (pin.__kind === "pending") return "Pending";
  return "";
};

const compareKeyAsc = (a, b) => {
  const ka = String(a ?? "");
  const kb = String(b ?? "");
  if (ka < kb) return -1;
  if (ka > kb) return 1;
  return 0;
};

/**
 * Collect the set of relative "(dq,dr)" cells previously occupied by members of this cluster
 * so expanding/shrinking clusters preserve their established silhouette.
 */
const buildStickyRelSet = (clusterPins, clusterSeedKey, prevSlotMap) => {
  const set = new Set();
  if (!prevSlotMap || prevSlotMap.size === 0) return set;
  for (let i = 0; i < clusterPins.length; i += 1) {
    const prev = prevSlotMap.get(clusterPins[i].__key);
    if (!prev) continue;
    if (prev.clusterSeedKey === clusterSeedKey) {
      set.add(cellKey(prev.dq, prev.dr));
    }
  }
  return set;
};

const minAngleDiffToList = (angle, angles) => {
  if (!angles || angles.length === 0) return 0;
  let best = Infinity;
  for (let i = 0; i < angles.length; i += 1) {
    const d = Math.abs(wrapAngleDiff(angle, angles[i]));
    if (d < best) best = d;
  }
  return best;
};

/**
 * Select cells from a partial outer ring in compass-logical order:
 * 1) Sticky relative cells already held by this cluster.
 * 2) Cells closest in compass bearing to the cluster's outermost pins.
 */
const selectPartialRingCells = (ringCoords, neededCount, pinEntries, stickyRelSet, hexSize) => {
  if (neededCount <= 0) return [];
  if (neededCount >= ringCoords.length) return ringCoords;

  const enriched = ringCoords.map((coord) => {
    const px = axialToPixel(coord.q, coord.r, hexSize);
    return {
      q: coord.q,
      r: coord.r,
      angle: Math.atan2(px.y, px.x),
      isSticky: stickyRelSet.has(cellKey(coord.q, coord.r)),
    };
  });

  const chosen = [];
  const used = new Uint8Array(enriched.length);

  // First keep sticky slots so existing outer pins don't jump around.
  for (let i = 0; i < enriched.length && chosen.length < neededCount; i += 1) {
    if (enriched[i].isSticky) {
      used[i] = 1;
      chosen.push({ q: enriched[i].q, r: enriched[i].r });
    }
  }

  if (chosen.length >= neededCount) return chosen;

  // Use outermost pins first to steer partial outer rings to the exact compass side.
  const sortedPins = [...pinEntries].sort(
    (a, b) => b.dist - a.dist || compareKeyAsc(a.pin.__key, b.pin.__key)
  );
  const targetAngles = sortedPins.slice(0, Math.max(neededCount * 2, 12)).map((p) => p.angle);

  // Match target pin angles one-by-one to closest unused ring cell.
  for (let p = 0; p < targetAngles.length && chosen.length < neededCount; p += 1) {
    const pinAngle = targetAngles[p];
    let bestIdx = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < enriched.length; i += 1) {
      if (used[i]) continue;
      const diff = Math.abs(wrapAngleDiff(pinAngle, enriched[i].angle));
      if (
        diff < bestDiff - 1e-6 ||
        (Math.abs(diff - bestDiff) <= 1e-6 &&
          bestIdx !== -1 &&
          (enriched[i].q < enriched[bestIdx].q ||
            (enriched[i].q === enriched[bestIdx].q && enriched[i].r < enriched[bestIdx].r)))
      ) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      used[bestIdx] = 1;
      chosen.push({ q: enriched[bestIdx].q, r: enriched[bestIdx].r });
    }
  }

  // Fallback for any remaining slots if fewer pins than needed.
  if (chosen.length < neededCount) {
    const remaining = [];
    for (let i = 0; i < enriched.length; i += 1) {
      if (!used[i]) remaining.push(i);
    }
    remaining.sort((ia, ib) => {
      const da = minAngleDiffToList(enriched[ia].angle, targetAngles);
      const db = minAngleDiffToList(enriched[ib].angle, targetAngles);
      return da - db || enriched[ia].q - enriched[ib].q || enriched[ia].r - enriched[ib].r;
    });
    for (let k = 0; k < remaining.length && chosen.length < neededCount; k += 1) {
      const idx = remaining[k];
      chosen.push({ q: enriched[idx].q, r: enriched[idx].r });
    }
  }

  return chosen;
};

/**
 * Select representative pins when a cluster exceeds available emoji slots.
 * Prioritizes:
 * 1) selectedPinId
 * 2) up to 2 recently approved pins
 * 3) sticky pins already visible in the previous zoom bucket (prevents emoji swapping)
 * 4) fixed 6-sector nested round-robin fill (monotonic: top(k1) subset of top(k2))
 */
const selectVisiblePins = (
  pinEntries,
  visibleCount,
  selectedPinId,
  recentApprovedKeySet,
  prevVisibleKeys
) => {
  if (pinEntries.length <= visibleCount) return pinEntries;

  const chosen = [];
  const chosenSet = new Set();

  // 1. Always include selected pin if inside this cluster.
  if (selectedPinId !== null && selectedPinId !== undefined) {
    for (let i = 0; i < pinEntries.length; i += 1) {
      if (pinEntries[i].pin.id === selectedPinId) {
        chosen.push(pinEntries[i]);
        chosenSet.add(i);
        break;
      }
    }
  }

  // 2. Include up to 2 recently approved pins.
  if (recentApprovedKeySet && recentApprovedKeySet.size > 0 && chosen.length < visibleCount) {
    const recents = [];
    for (let i = 0; i < pinEntries.length; i += 1) {
      if (chosenSet.has(i)) continue;
      const p = pinEntries[i].pin;
      const bKey = p.id ?? p.__key;
      if (bKey !== null && bKey !== undefined && recentApprovedKeySet.has(bKey)) {
        recents.push({ i, entry: pinEntries[i], approvedAtMs: p.approvedAtMs || 0 });
      }
    }
    recents.sort(
      (a, b) =>
        b.approvedAtMs - a.approvedAtMs || compareKeyAsc(a.entry.pin.__key, b.entry.pin.__key)
    );
    const limit = Math.min(2, visibleCount - chosen.length, recents.length);
    for (let k = 0; k < limit; k += 1) {
      chosen.push(recents[k].entry);
      chosenSet.add(recents[k].i);
    }
  }

  // 3. Sector-balanced sticky continuity: keep pins already visible at the previous zoom
  // bucket, interleaved round-robin across the 6 compass sectors so merging halves both
  // retain their core visible emojis instead of discarding one side.
  if (prevVisibleKeys && prevVisibleKeys.size > 0 && chosen.length < visibleCount) {
    const stickyBuckets = Array.from({ length: NUM_SECTORS }, () => []);
    for (let i = 0; i < pinEntries.length; i += 1) {
      if (chosenSet.has(i)) continue;
      if (!prevVisibleKeys.has(pinEntries[i].pin.__key)) continue;
      const entry = pinEntries[i];
      const norm = (entry.angle + Math.PI) / (Math.PI * 2);
      const sectorIdx = Math.min(NUM_SECTORS - 1, Math.max(0, Math.floor(norm * NUM_SECTORS)));
      stickyBuckets[sectorIdx].push({ i, entry });
    }
    for (let s = 0; s < NUM_SECTORS; s += 1) {
      if (stickyBuckets[s].length > 1) {
        stickyBuckets[s].sort(
          (a, b) =>
            a.entry.dist - b.entry.dist || compareKeyAsc(a.entry.pin.__key, b.entry.pin.__key)
        );
      }
    }
    let round = 0;
    while (chosen.length < visibleCount) {
      let addedInRound = false;
      for (let s = 0; s < NUM_SECTORS && chosen.length < visibleCount; s += 1) {
        const bucket = stickyBuckets[s];
        if (round < bucket.length) {
          chosen.push(bucket[round].entry);
          chosenSet.add(bucket[round].i);
          addedInRound = true;
        }
      }
      if (!addedInRound) break;
      round += 1;
    }
  }

  // 4. Fixed 6-sector nested round-robin fill.
  if (chosen.length < visibleCount) {
    const buckets = Array.from({ length: NUM_SECTORS }, () => []);
    for (let i = 0; i < pinEntries.length; i += 1) {
      if (chosenSet.has(i)) continue;
      const entry = pinEntries[i];
      const norm = (entry.angle + Math.PI) / (Math.PI * 2);
      const sectorIdx = Math.min(NUM_SECTORS - 1, Math.max(0, Math.floor(norm * NUM_SECTORS)));
      buckets[sectorIdx].push({ i, entry });
    }

    for (let s = 0; s < NUM_SECTORS; s += 1) {
      const bucket = buckets[s];
      if (bucket.length <= 1) continue;
      bucket.sort((a, b) => a.entry.dist - b.entry.dist);
      const medianDist = bucket[Math.floor(bucket.length / 2)].entry.dist;
      bucket.sort((a, b) => {
        const ap = a.entry.pin.__kind === "pending" ? 1 : 0;
        const bp = b.entry.pin.__kind === "pending" ? 1 : 0;
        if (ap !== bp) return ap - bp;
        const da = Math.abs(a.entry.dist - medianDist);
        const db = Math.abs(b.entry.dist - medianDist);
        if (Math.abs(da - db) > 1e-6) return da - db;
        return compareKeyAsc(a.entry.pin.__key, b.entry.pin.__key);
      });
    }

    let round = 0;
    while (chosen.length < visibleCount) {
      let addedInRound = false;
      for (let s = 0; s < NUM_SECTORS && chosen.length < visibleCount; s += 1) {
        const bucket = buckets[s];
        if (round < bucket.length) {
          chosen.push(bucket[round].entry);
          chosenSet.add(bucket[round].i);
          addedInRound = true;
        }
      }
      if (!addedInRound) break;
      round += 1;
    }
  }

  return chosen;
};

/**
 * Sticky-first + minimum-screen-jump + 4-pass 2-opt slot assignment.
 *
 * Pass 1 strictly locks pins belonging to the SAME cluster whose previous relative
 * (dq, dr) slot is still open and within 0.9 * hexSpacing (never reusing an absorbed
 * cluster's offsets relative to a different center).
 * Pass 2 matches remaining/merging pins by minimum Euclidean jump from their exact
 * previous rendered position (falling back to compass + radial distance for cold pins),
 * followed by up to 4 passes of 2-opt untangling to eliminate path crossovers.
 */
const assignPinsToSlots = (
  pinEntries,
  slots,
  anchorCell,
  prevSlotMap,
  clusterSeedKey,
  getPrevPos,
  getSlotPos,
  hexSpacing
) => {
  const m = Math.min(pinEntries.length, slots.length);
  if (m === 0) return [];

  const pinAssigned = new Uint8Array(pinEntries.length);
  const slotAssigned = new Uint8Array(slots.length);
  const assignments = [];
  const invHex = hexSpacing > 1e-6 ? 1 / hexSpacing : 1;

  // Precompute previous rendered positions for pins in prevSlotMap.
  const prevPositions = new Array(pinEntries.length);
  if (prevSlotMap && prevSlotMap.size > 0 && typeof getPrevPos === "function") {
    for (let i = 0; i < pinEntries.length; i += 1) {
      const prev = prevSlotMap.get(pinEntries[i].pin.__key);
      if (prev && prev.anchorLngLat) {
        const pos = getPrevPos(prev);
        if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
          prevPositions[i] = pos;
        }
      }
    }
  }

  // Map relative "(dq,dr)" -> slot index.
  const slotByRel = new Map();
  for (let i = 0; i < slots.length; i += 1) {
    const s = slots[i];
    slotByRel.set(cellKey(s.q - anchorCell.q, s.r - anchorCell.r), i);
  }

  // Pass 1: Strict same-cluster stationary lock ONLY.
  if (prevSlotMap && prevSlotMap.size > 0) {
    const lockMaxDist = hexSpacing * 0.9;
    const sameCluster = [];
    for (let i = 0; i < pinEntries.length; i += 1) {
      const entry = pinEntries[i];
      const prev = prevSlotMap.get(entry.pin.__key);
      if (!prev || prev.clusterSeedKey !== clusterSeedKey) continue;
      const slotIdx = slotByRel.get(cellKey(prev.dq, prev.dr));
      if (slotIdx === undefined) continue;
      const prevPos = prevPositions[i];
      const slotPos = getSlotPos ? getSlotPos(slots[slotIdx]) : null;
      if (prevPos && slotPos) {
        if (Math.hypot(prevPos.x - slotPos.x, prevPos.y - slotPos.y) > lockMaxDist) continue;
      } else if (slots[slotIdx].ring > 0) {
        if (Math.abs(wrapAngleDiff(entry.angle, slots[slotIdx].angle)) > STICKY_MAX_ANGLE_DIFF) {
          continue;
        }
      }
      sameCluster.push({ pinIdx: i, slotIdx, dist: entry.dist, key: entry.pin.__key });
    }

    sameCluster.sort((a, b) => a.dist - b.dist || compareKeyAsc(a.key, b.key));
    for (let i = 0; i < sameCluster.length; i += 1) {
      const { pinIdx, slotIdx } = sameCluster[i];
      if (pinAssigned[pinIdx] || slotAssigned[slotIdx]) continue;
      pinAssigned[pinIdx] = 1;
      slotAssigned[slotIdx] = 1;
      assignments.push({ pinEntry: pinEntries[pinIdx], slot: slots[slotIdx] });
    }
  }

  // Collect remaining unassigned pins (with their prevPos) and slots (with their slotPos).
  const freePins = [];
  for (let i = 0; i < pinEntries.length; i += 1) {
    if (!pinAssigned[i]) {
      freePins.push({ pinEntry: pinEntries[i], prevPos: prevPositions[i] || null });
    }
  }
  const freeSlots = [];
  for (let i = 0; i < slots.length; i += 1) {
    if (!slotAssigned[i]) {
      freeSlots.push({ slot: slots[i], slotPos: getSlotPos ? getSlotPos(slots[i]) : null });
    }
  }

  if (freePins.length === 0 || freeSlots.length === 0) {
    return assignments;
  }

  let maxPinDist = 1e-6;
  for (let i = 0; i < pinEntries.length; i += 1) {
    if (pinEntries[i].dist > maxPinDist) maxPinDist = pinEntries[i].dist;
  }
  let maxSlotDist = 1e-6;
  for (let i = 0; i < slots.length; i += 1) {
    if (slots[i].dist > maxSlotDist) maxSlotDist = slots[i].dist;
  }

  const slotCost = (pinItem, slotItem) => {
    if (pinItem.prevPos && slotItem.slotPos) {
      const jumpNorm =
        Math.hypot(pinItem.prevPos.x - slotItem.slotPos.x, pinItem.prevPos.y - slotItem.slotPos.y) *
        invHex;
      const angleDiff = wrapAngleDiff(pinItem.pinEntry.angle, slotItem.slot.angle);
      return jumpNorm * jumpNorm * 4.0 + angleDiff * angleDiff * 0.6;
    }
    const angleDiff = wrapAngleDiff(pinItem.pinEntry.angle, slotItem.slot.angle);
    const radialDiff = pinItem.pinEntry.dist / maxPinDist - slotItem.slot.dist / maxSlotDist;
    return angleDiff * angleDiff * 3.0 + radialDiff * radialDiff * 0.8;
  };

  // Pass 2: Reserve center slot (ring 0) if still open.
  const centerIdx = freeSlots.findIndex((s) => s.slot.ring === 0);
  if (centerIdx !== -1 && freePins.length > 0) {
    const centerSlotItem = freeSlots[centerIdx];
    const hasAnyPrev = freePins.some((p) => p.prevPos && centerSlotItem.slotPos);
    let bestPinIdx = 0;
    let bestCenterScore = Infinity;
    for (let p = 0; p < freePins.length; p += 1) {
      const item = freePins[p];
      let score;
      if (hasAnyPrev && item.prevPos && centerSlotItem.slotPos) {
        const jumpNorm =
          Math.hypot(
            item.prevPos.x - centerSlotItem.slotPos.x,
            item.prevPos.y - centerSlotItem.slotPos.y
          ) * invHex;
        const distNorm = item.pinEntry.dist / maxPinDist;
        score = jumpNorm * jumpNorm * 4.0 + distNorm * distNorm * 1.2;
      } else if (hasAnyPrev) {
        score = 1e9 + item.pinEntry.dist;
      } else {
        score = item.pinEntry.dist;
      }
      if (
        score < bestCenterScore - 1e-9 ||
        (Math.abs(score - bestCenterScore) <= 1e-9 &&
          compareKeyAsc(item.pinEntry.pin.__key, freePins[bestPinIdx].pinEntry.pin.__key) < 0)
      ) {
        bestCenterScore = score;
        bestPinIdx = p;
      }
    }
    const centerPinItem = freePins.splice(bestPinIdx, 1)[0];
    freeSlots.splice(centerIdx, 1);
    assignments.push({ pinEntry: centerPinItem.pinEntry, slot: centerSlotItem.slot });
  }

  if (freePins.length === 0 || freeSlots.length === 0) {
    return assignments;
  }

  // Sort pins that HAVE prevPos first by shortest jump to any remaining slot, then cold pins by dist.
  const withMinJump = freePins.map((item) => {
    if (!item.prevPos) return { item, hasPrev: 0, metric: item.pinEntry.dist };
    let minD = Infinity;
    for (let s = 0; s < freeSlots.length; s += 1) {
      const sp = freeSlots[s].slotPos;
      if (!sp) continue;
      const d = Math.hypot(item.prevPos.x - sp.x, item.prevPos.y - sp.y);
      if (d < minD) minD = d;
    }
    return { item, hasPrev: 1, metric: minD };
  });
  withMinJump.sort(
    (a, b) =>
      b.hasPrev - a.hasPrev ||
      a.metric - b.metric ||
      compareKeyAsc(a.item.pinEntry.pin.__key, b.item.pinEntry.pin.__key)
  );

  // Greedy best-cost match for remaining pins.
  const pass2Pairs = [];
  const slotUsed = new Uint8Array(freeSlots.length);
  for (let p = 0; p < withMinJump.length; p += 1) {
    const pinItem = withMinJump[p].item;
    let bestIdx = -1;
    let bestCost = Infinity;
    for (let s = 0; s < freeSlots.length; s += 1) {
      if (slotUsed[s]) continue;
      const cost = slotCost(pinItem, freeSlots[s]);
      if (cost < bestCost) {
        bestCost = cost;
        bestIdx = s;
      }
    }
    if (bestIdx !== -1) {
      slotUsed[bestIdx] = 1;
      pass2Pairs.push({ pinItem, slotItem: freeSlots[bestIdx] });
    }
  }

  // Up to 4 lightweight 2-opt untangling passes over Pass-2 pairs ONLY (zero crossovers).
  for (let pass = 0; pass < 4; pass += 1) {
    let improved = false;
    for (let i = 0; i < pass2Pairs.length; i += 1) {
      for (let j = i + 1; j < pass2Pairs.length; j += 1) {
        const a = pass2Pairs[i];
        const b = pass2Pairs[j];
        const curCost = slotCost(a.pinItem, a.slotItem) + slotCost(b.pinItem, b.slotItem);
        const swapCost = slotCost(a.pinItem, b.slotItem) + slotCost(b.pinItem, a.slotItem);
        if (swapCost + 1e-6 < curCost) {
          const tmp = a.slotItem;
          a.slotItem = b.slotItem;
          b.slotItem = tmp;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  for (let i = 0; i < pass2Pairs.length; i += 1) {
    assignments.push({ pinEntry: pass2Pairs[i].pinItem.pinEntry, slot: pass2Pairs[i].slotItem.slot });
  }

  return assignments;
};

/**
 * Lay out bounded-radius clusters onto a shared hexagonal lattice so adjacent
 * clusters nest edge-to-edge instead of overlapping or collapsing into mega-blobs.
 */
export const layoutClustersOnHexLattice = (clusters, options = {}) => {
  const {
    selectedPinId = null,
    recentApprovedKeySet = null,
    prevSlotMap = null,
    prevVisibleKeys = null,
    formatLabel = defaultFormatLabel,
    defaultEmoji = "🙂",
    pendingEmoji = "❗",
    layoutZoom = null,
    globeCenterLat = null,
  } = options;

  const nodes = [];
  const pinMembership = new Map();
  const slotMap = new Map();
  const visibleKeys = new Set();

  if (!clusters || clusters.length === 0) {
    return { nodes, pinMembership, slotMap, visibleKeys };
  }

  const tier = clusters[0].tier;
  const useSphere = clusters[0].useSphere;
  const baseWorldSize = clusters[0].worldSize;
  const worldSize = Number.isFinite(layoutZoom)
    ? 512 * Math.pow(2, layoutZoom)
    : baseWorldSize;
  const coordScale = worldSize / baseWorldSize;
  const baseGlobeRadiusPx = Number.isFinite(layoutZoom)
    ? worldSize / (2 * Math.PI)
    : clusters[0].globeRadiusPx;
  // Match MapLibre's globe radius magnification (1 / cos(center.lat)) so shared
  // hex-lattice anchors keep consistent screen spacing across latitudes.
  const cosCenterLat =
    useSphere && Number.isFinite(globeCenterLat)
      ? Math.max(0.35, Math.cos((globeCenterLat * Math.PI) / 180))
      : 1;
  const globeRadiusPx = baseGlobeRadiusPx / cosCenterLat;
  const hexSpacing = PIN_DIAMETER * tier.clusterPinScale + 3.5;
  const hexSize = hexSpacing / SQRT3;

  // Estimate each cluster's max visual radius for interacting-group detection.
  const meta = clusters.map((cluster, idx) => {
    const count = cluster.pins.length;
    const isSingle = count === 1;
    const estSlots = Math.min(count, tier.maxSlots);
    const estRing = Math.min(tier.maxRing, minRingForSlots(estSlots));
    const estRadius = isSingle
      ? PIN_DIAMETER * tier.singlePinScale * 0.5
      : estRing * hexSpacing + hexSpacing * 0.55;
    return { idx, cluster, count, isSingle, estRadius };
  });

  // Detect interacting groups via spatial hash + Union-Find.
  // Include ~1.15 hex step margin so clusters that spill 1 ring when interlocking
  // also pull nearby single pins onto the shared hex lattice instead of overlapping them.
  const maxEstRadius = meta.reduce((m, entry) => Math.max(m, entry.estRadius), hexSpacing);
  const gapMargin = hexSpacing * 1.15;
  const maxConnectPx = maxEstRadius * 2 + gapMargin;
  const gridCell = useSphere
    ? Math.max(0.01, maxConnectPx / globeRadiusPx)
    : Math.max(10, maxConnectPx);
  const uf = new UnionFind(clusters.length);
  const grid = new Map();

  for (let i = 0; i < meta.length; i += 1) {
    const c = meta[i].cluster;
    const key = useSphere
      ? `${Math.floor(c.ux / gridCell)},${Math.floor(c.uy / gridCell)},${Math.floor(c.uz / gridCell)}`
      : `${Math.floor((c.cx * coordScale) / gridCell)},${Math.floor((c.cy * coordScale) / gridCell)}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }

  for (let i = 0; i < meta.length; i += 1) {
    const a = meta[i];
    const ca = a.cluster;
    if (useSphere) {
      const gx = Math.floor(ca.ux / gridCell);
      const gy = Math.floor(ca.uy / gridCell);
      const gz = Math.floor(ca.uz / gridCell);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dz = -1; dz <= 1; dz += 1) {
            const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k += 1) {
              const j = bucket[k];
              if (j <= i) continue;
              const b = meta[j];
              const cb = b.cluster;
              const chord = Math.hypot(ca.ux - cb.ux, ca.uy - cb.uy, ca.uz - cb.uz);
              const distPx = chord * globeRadiusPx;
              if (distPx <= a.estRadius + b.estRadius + gapMargin) {
                uf.union(i, j);
              }
            }
          }
        }
      }
    } else {
      const gx = Math.floor((ca.cx * coordScale) / gridCell);
      const gy = Math.floor((ca.cy * coordScale) / gridCell);
      for (let dx = -1; dx <= 1; dx += 1) {
        for (let dy = -1; dy <= 1; dy += 1) {
          const bucket = grid.get(`${gx + dx},${gy + dy}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 1) {
            const j = bucket[k];
            if (j <= i) continue;
            const b = meta[j];
            const cb = b.cluster;
            const distPx = Math.hypot(
              (ca.cx - cb.cx) * coordScale,
              (ca.cy - cb.cy) * coordScale
            );
            if (distPx <= a.estRadius + b.estRadius + gapMargin) {
              uf.union(i, j);
            }
          }
        }
      }
    }
  }

  const groupsMap = new Map();
  for (let i = 0; i < meta.length; i += 1) {
    const root = uf.find(i);
    let group = groupsMap.get(root);
    if (!group) {
      group = [];
      groupsMap.set(root, group);
    }
    group.push(meta[i]);
  }

  const emitClusterFromSlots = (
    cluster,
    anchorLngLat,
    claimedCells,
    anchorCell,
    pinScale,
    projectPinRelative,
    transformOffset = null
  ) => {
    const clusterPins = cluster.pins;
    const count = clusterPins.length;

    // Record membership for every pin in this cluster (including badge-hidden pins).
    for (let i = 0; i < count; i += 1) {
      pinMembership.set(clusterPins[i].__key, anchorLngLat);
    }

    if (count === 1) {
      const pin = clusterPins[0];
      const isSelected =
        selectedPinId !== null && selectedPinId !== undefined && pin.id === selectedPinId;
      nodes.push({
        key: pin.__key,
        isBadge: false,
        isPlus: false,
        badgeText: null,
        hiddenCount: 0,
        pin,
        icon: pin.__kind === "pending" ? pendingEmoji : pin.icon || defaultEmoji,
        anchorLngLat,
        dx: 0,
        dy: 0,
        scale: pinScale,
        clusterSize: 1,
        clusterSeedKey: cluster.seedPinKey,
        memberBounds: cluster.bounds,
        focusCenter: cluster.denseLngLat,
        category: pin.__kind,
        sortOrder: pin.__order ?? 0,
        isSelected,
        labelText: formatLabel(pin),
      });
      slotMap.set(pin.__key, {
        clusterSeedKey: cluster.seedPinKey,
        dq: 0,
        dr: 0,
        anchorLngLat,
        dx: 0,
        dy: 0,
      });
      visibleKeys.add(pin.__key);
      return;
    }

    const anchorPx = axialToPixel(anchorCell.q, anchorCell.r, hexSize);
    const enrichedSlots = claimedCells
      .map((cell) => {
        const px = axialToPixel(cell.q, cell.r, hexSize);
        const relX = px.x - anchorPx.x;
        const relY = px.y - anchorPx.y;
        const off = transformOffset ? transformOffset(relX, relY) : { dx: relX, dy: relY };
        const ring = hexDistance(cell.q, cell.r, anchorCell.q, anchorCell.r);
        return {
          q: cell.q,
          r: cell.r,
          dx: off.dx,
          dy: off.dy,
          ring,
          dist: Math.hypot(off.dx, off.dy),
          angle: Math.atan2(off.dy, off.dx),
        };
      })
      .sort((a, b) => a.ring - b.ring || a.dist - b.dist || a.angle - b.angle);

    const needsBadge = count > enrichedSlots.length;
    let emojiSlots;

    if (needsBadge) {
      const badgeSlot = enrichedSlots[0];
      const visibleCount = Math.max(0, enrichedSlots.length - 1);
      const hiddenCount = visibleCount > 0 ? count - visibleCount : count;
      const badgeText = formatBadgeCount(hiddenCount, visibleCount > 0);
      const clusterCity = resolveClusterCityLabel(cluster);
      nodes.push({
        key: `cluster-badge-${cluster.seedPinKey}`,
        isBadge: true,
        isPlus: true,
        badgeText,
        hiddenCount,
        pin: null,
        icon: null,
        anchorLngLat,
        dx: badgeSlot.dx,
        dy: badgeSlot.dy,
        scale: tier.clusterPinScale,
        clusterSize: count,
        clusterSeedKey: cluster.seedPinKey,
        memberBounds: cluster.bounds,
        focusCenter: cluster.denseLngLat,
        category: "cluster",
        sortOrder: -1,
        isSelected: false,
        cityTitle: clusterCity.title,
        citySubtitle: clusterCity.subtitle,
        labelText: clusterCity.text,
      });
      emojiSlots = enrichedSlots.slice(1);
    } else {
      emojiSlots = enrichedSlots.slice(0, count);
    }

    if (emojiSlots.length === 0) return;

    const pinEntries = clusterPins.map((pin) => {
      const rel = projectPinRelative(pin);
      return {
        pin,
        dist: Math.hypot(rel.x, rel.y),
        angle: Math.atan2(rel.y, rel.x),
      };
    });

    const visiblePins = selectVisiblePins(
      pinEntries,
      emojiSlots.length,
      selectedPinId,
      recentApprovedKeySet,
      prevVisibleKeys
    );

    const anchorVec = useSphere
      ? lngLatToUnitVec(anchorLngLat[0], anchorLngLat[1])
      : null;
    const clusterBasis = useSphere
      ? buildTangentBasis(anchorVec.ux, anchorVec.uy, anchorVec.uz)
      : null;
    const anchorWorldPx = useSphere
      ? null
      : projectToWorldPx(anchorLngLat[0], anchorLngLat[1], worldSize);

    const getPrevPos = (prev) => {
      if (useSphere) {
        const v = lngLatToUnitVec(prev.anchorLngLat[0], prev.anchorLngLat[1]);
        const dx = v.ux - clusterBasis.gx;
        const dy = v.uy - clusterBasis.gy;
        const dz = v.uz - clusterBasis.gz;
        return {
          x:
            (dx * clusterBasis.ex + dy * clusterBasis.ey + dz * clusterBasis.ez) *
              globeRadiusPx +
            (prev.dx ?? 0),
          y:
            -(dx * clusterBasis.nx + dy * clusterBasis.ny + dz * clusterBasis.nz) *
              globeRadiusPx +
            (prev.dy ?? 0),
        };
      }
      const p = projectToWorldPx(prev.anchorLngLat[0], prev.anchorLngLat[1], worldSize);
      return { x: p.wx + (prev.dx ?? 0), y: p.wy + (prev.dy ?? 0) };
    };

    const getSlotPos = (slot) => {
      if (useSphere) {
        return { x: slot.dx, y: slot.dy };
      }
      return { x: anchorWorldPx.wx + slot.dx, y: anchorWorldPx.wy + slot.dy };
    };

    const assignments = assignPinsToSlots(
      visiblePins,
      emojiSlots,
      anchorCell,
      prevSlotMap,
      cluster.seedPinKey,
      getPrevPos,
      getSlotPos,
      hexSpacing
    );
    for (let i = 0; i < assignments.length; i += 1) {
      const { pinEntry, slot } = assignments[i];
      const pin = pinEntry.pin;
      const isSelected =
        selectedPinId !== null && selectedPinId !== undefined && pin.id === selectedPinId;
      nodes.push({
        key: pin.__key,
        isBadge: false,
        isPlus: false,
        badgeText: null,
        hiddenCount: 0,
        pin,
        icon: pin.__kind === "pending" ? pendingEmoji : pin.icon || defaultEmoji,
        anchorLngLat,
        dx: slot.dx,
        dy: slot.dy,
        scale: tier.clusterPinScale,
        clusterSize: count,
        clusterSeedKey: cluster.seedPinKey,
        memberBounds: cluster.bounds,
        focusCenter: cluster.denseLngLat,
        category: pin.__kind,
        sortOrder: pin.__order ?? 0,
        isSelected,
        labelText: formatLabel(pin),
      });
      slotMap.set(pin.__key, {
        clusterSeedKey: cluster.seedPinKey,
        dq: slot.q - anchorCell.q,
        dr: slot.r - anchorCell.r,
        anchorLngLat,
        dx: slot.dx,
        dy: slot.dy,
      });
      visibleKeys.add(pin.__key);
    }
  };

  // Layout each interacting group.
  groupsMap.forEach((group) => {
    // Case 1: Isolated single pin (exact geographic coordinate, zero drift).
    if (group.length === 1 && group[0].isSingle) {
      const cluster = group[0].cluster;
      emitClusterFromSlots(
        cluster,
        cluster.anchorLngLat,
        [{ q: 0, r: 0 }],
        { q: 0, r: 0 },
        tier.singlePinScale,
        () => ({ x: 0, y: 0 })
      );
      return;
    }

    // Case 2: Isolated multi-pin cluster (local lattice centered at (0,0), zero drift).
    if (group.length === 1 && !group[0].isSingle) {
      const cluster = group[0].cluster;
      const targetSlots = Math.min(cluster.pins.length, tier.maxSlots);
      const basis = useSphere ? buildTangentBasis(cluster.ux, cluster.uy, cluster.uz) : null;
      const projectPinRel = useSphere
        ? (pin) => {
            const dx = pin.ux - basis.gx;
            const dy = pin.uy - basis.gy;
            const dz = pin.uz - basis.gz;
            return {
              x: (dx * basis.ex + dy * basis.ey + dz * basis.ez) * globeRadiusPx,
              y: -(dx * basis.nx + dy * basis.ny + dz * basis.nz) * globeRadiusPx,
            };
          }
        : (pin) => ({
            x: (pin.wx - cluster.cx) * coordScale,
            y: (pin.wy - cluster.cy) * coordScale,
          });

      const pinEntries = cluster.pins.map((pin) => {
        const rel = projectPinRel(pin);
        return {
          pin,
          dist: Math.hypot(rel.x, rel.y),
          angle: Math.atan2(rel.y, rel.x),
        };
      });
      const stickyRelSet = buildStickyRelSet(cluster.pins, cluster.seedPinKey, prevSlotMap);

      const claimed = [{ q: 0, r: 0 }];
      for (let ring = 1; ring <= tier.maxRing && claimed.length < targetSlots; ring += 1) {
        const ringCoords = getRingCoords(ring);
        const needed = targetSlots - claimed.length;
        if (needed >= ringCoords.length) {
          for (let k = 0; k < ringCoords.length; k += 1) {
            claimed.push(ringCoords[k]);
          }
        } else {
          const partial = selectPartialRingCells(
            ringCoords,
            needed,
            pinEntries,
            stickyRelSet,
            hexSize
          );
          for (let k = 0; k < partial.length; k += 1) {
            claimed.push(partial[k]);
          }
        }
      }

      emitClusterFromSlots(
        cluster,
        cluster.anchorLngLat,
        claimed,
        { q: 0, r: 0 },
        tier.clusterPinScale,
        projectPinRel
      );
      return;
    }

    // Case 3: Interacting group (>= 2 clusters or pins near each other) -> shared hex lattice.
    const sorted = [...group].sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return compareKeyAsc(a.cluster.seedPinKey, b.cluster.seedPinKey);
    });

    let basis = null;
    let originX = 0;
    let originY = 0;

    if (useSphere) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let i = 0; i < sorted.length; i += 1) {
        const c = sorted[i].cluster;
        sx += c.ux * sorted[i].count;
        sy += c.uy * sorted[i].count;
        sz += c.uz * sorted[i].count;
      }
      const len = Math.hypot(sx, sy, sz) || 1;
      basis = buildTangentBasis(sx / len, sy / len, sz / len);
    } else {
      // Fixed global Mercator world-pixel hex lattice origin so merging two clusters
      // never shifts the lattice origin of uninvolved neighboring clusters.
      originX = 0;
      originY = 0;
    }

    const toLocal = useSphere
      ? (ux, uy, uz) => ({
          x: (ux * basis.ex + uy * basis.ey + uz * basis.ez) * globeRadiusPx,
          y: -(ux * basis.nx + uy * basis.ny + uz * basis.nz) * globeRadiusPx,
        })
      : (wx, wy) => ({ x: wx - originX, y: wy - originY });

    const fromLocalToLngLat = useSphere
      ? (lx, ly) => expMapToLngLat(basis, lx, ly, globeRadiusPx)
      : (lx, ly) => unprojectFromWorldPx(originX + lx, originY + ly, worldSize);

    const states = sorted.map((entry, gIdx) => {
      const c = entry.cluster;
      const local = useSphere
        ? toLocal(c.ux, c.uy, c.uz)
        : toLocal(c.cx * coordScale, c.cy * coordScale);
      const willLikelyBadge = entry.count > tier.maxSlots;
      const stickyRelSet = entry.isSingle
        ? new Set()
        : buildStickyRelSet(c.pins, c.seedPinKey, prevSlotMap);
      const pinAngles = [];
      if (!entry.isSingle) {
        for (let k = 0; k < c.pins.length; k += 1) {
          const p = c.pins[k];
          if (useSphere) {
            const pLocal = toLocal(p.ux, p.uy, p.uz);
            pinAngles.push(Math.atan2(pLocal.y - local.y, pLocal.x - local.x));
          } else {
            pinAngles.push(Math.atan2(p.wy - c.cy, p.wx - c.cx));
          }
        }
      }
      return {
        gIdx,
        cluster: c,
        count: entry.count,
        isSingle: entry.isSingle,
        willLikelyBadge,
        targetSlots: Math.min(entry.count, tier.maxSlots),
        localX: local.x,
        localY: local.y,
        stickyRelSet,
        pinAngles,
        anchorCell: null,
        claimedCells: [],
      };
    });

    const occupied = new Map();
    const badgedAnchors = [];
    const multiAnchors = [];

    const findBestFreeCell = (
      idealQ,
      idealR,
      targetX,
      targetY,
      minBadgeDist,
      minMultiDist,
      maxSearchRing
    ) => {
      const candidates = [];
      for (let ring = 0; ring <= maxSearchRing; ring += 1) {
        const ringCoords = getRingCoords(ring);
        for (let k = 0; k < ringCoords.length; k += 1) {
          const q = idealQ + ringCoords[k].q;
          const r = idealR + ringCoords[k].r;
          if (occupied.has(cellKey(q, r))) continue;
          if (minBadgeDist > 0) {
            let tooClose = false;
            for (let b = 0; b < badgedAnchors.length; b += 1) {
              if (hexDistance(q, r, badgedAnchors[b].q, badgedAnchors[b].r) < minBadgeDist) {
                tooClose = true;
                break;
              }
            }
            if (tooClose) continue;
          }
          if (minMultiDist > 0) {
            let tooClose = false;
            for (let m = 0; m < multiAnchors.length; m += 1) {
              if (hexDistance(q, r, multiAnchors[m].q, multiAnchors[m].r) < minMultiDist) {
                tooClose = true;
                break;
              }
            }
            if (tooClose) continue;
          }
          const px = axialToPixel(q, r, hexSize);
          candidates.push({
            q,
            r,
            distSq: (px.x - targetX) ** 2 + (px.y - targetY) ** 2,
          });
        }
        if (candidates.length > 0 && ring >= 1) {
          candidates.sort((a, b) => a.distSq - b.distSq || a.q - b.q || a.r - b.r);
          return { q: candidates[0].q, r: candidates[0].r };
        }
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => a.distSq - b.distSq || a.q - b.q || a.r - b.r);
        return { q: candidates[0].q, r: candidates[0].r };
      }
      return null;
    };

    // Phase A: Reserve anchor cells (multi-pin clusters first, then single pins).
    const multiStates = states.filter((st) => !st.isSingle);
    const singleStates = states.filter((st) => st.isSingle);

    for (let i = 0; i < multiStates.length; i += 1) {
      const st = multiStates[i];
      const ideal = pixelToAxialRound(st.localX, st.localY, hexSize);
      let cell = null;
      if (st.willLikelyBadge && badgedAnchors.length > 0) {
        cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 2, 0, 3);
        if (!cell) {
          cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 1, 0, 5);
        }
      } else if (st.count >= 3 && multiAnchors.length > 0) {
        cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 0, 2, 3);
        if (!cell) {
          cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 0, 1, 6);
        }
      } else {
        cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 0, 0, 5);
      }
      if (!cell) {
        cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 0, 0, 10) || ideal;
      }
      st.anchorCell = cell;
      st.claimedCells.push(cell);
      occupied.set(cellKey(cell.q, cell.r), st.gIdx);
      multiAnchors.push(cell);
      if (st.willLikelyBadge) {
        badgedAnchors.push(cell);
      }
    }

    for (let i = 0; i < singleStates.length; i += 1) {
      const st = singleStates[i];
      const ideal = pixelToAxialRound(st.localX, st.localY, hexSize);
      const cell = findBestFreeCell(ideal.q, ideal.r, st.localX, st.localY, 0, 0, 8) || ideal;
      st.anchorCell = cell;
      st.claimedCells.push(cell);
      occupied.set(cellKey(cell.q, cell.r), st.gIdx);
    }

    // Phase B: Ring-by-ring Voronoi + sticky + compass-preferred cell claiming.
    for (let ring = 1; ring <= tier.maxRing; ring += 1) {
      const ringCoords = getRingCoords(ring);
      const candidates = [];

      for (let i = 0; i < multiStates.length; i += 1) {
        const st = multiStates[i];
        const remainingNeeded = st.targetSlots - st.claimedCells.length;
        if (remainingNeeded <= 0) continue;

        const isPartial = remainingNeeded < ringCoords.length;
        const anchorPx = axialToPixel(st.anchorCell.q, st.anchorCell.r, hexSize);

        for (let k = 0; k < ringCoords.length; k += 1) {
          const dq = ringCoords[k].q;
          const dr = ringCoords[k].r;
          const q = st.anchorCell.q + dq;
          const r = st.anchorCell.r + dr;
          if (occupied.has(cellKey(q, r))) continue;

          const px = axialToPixel(q, r, hexSize);
          const dSelf = Math.hypot(px.x - st.localX, px.y - st.localY);
          let dNearestOther = Infinity;
          for (let j = 0; j < multiStates.length; j += 1) {
            if (j === i) continue;
            const other = multiStates[j];
            const dOther = Math.hypot(px.x - other.localX, px.y - other.localY);
            if (dOther < dNearestOther) dNearestOther = dOther;
          }
          const ratio = Number.isFinite(dNearestOther)
            ? dSelf / (dNearestOther + 1e-6)
            : 0;
          const isSticky = st.stickyRelSet.has(cellKey(dq, dr)) ? 0 : 1;
          const cellAngle = Math.atan2(px.y - anchorPx.y, px.x - anchorPx.x);
          const angleScore = isPartial
            ? minAngleDiffToList(cellAngle, st.pinAngles) + ratio * 0.45
            : ratio;

          candidates.push({
            st,
            q,
            r,
            voronoiBucket: ratio <= 1.05 ? 0 : 1,
            isSticky,
            angleScore,
            ratio,
            dSelf,
            seedKey: st.cluster.seedPinKey,
          });
        }
      }

      candidates.sort(
        (a, b) =>
          a.voronoiBucket - b.voronoiBucket ||
          a.isSticky - b.isSticky ||
          a.angleScore - b.angleScore ||
          a.ratio - b.ratio ||
          a.dSelf - b.dSelf ||
          compareKeyAsc(a.seedKey, b.seedKey) ||
          a.q - b.q ||
          a.r - b.r
      );

      for (let c = 0; c < candidates.length; c += 1) {
        const cand = candidates[c];
        if (cand.st.claimedCells.length >= cand.st.targetSlots) continue;
        const k = cellKey(cand.q, cand.r);
        if (occupied.has(k)) continue;
        occupied.set(k, cand.st.gIdx);
        cand.st.claimedCells.push({ q: cand.q, r: cand.r });
      }
    }

    // Emit nodes for every cluster in the interacting group.
    // Every cluster uses its own snapped geographic anchorLngLat plus tight local
    // screen-space (dx, dy) offsets so honeycombs stay compact at all latitudes/zooms
    // while MapView clips exact positions against the perspective globe disc rim.
    for (let i = 0; i < states.length; i += 1) {
      const st = states[i];
      const anchorPx = axialToPixel(st.anchorCell.q, st.anchorCell.r, hexSize);
      const anchorLngLat = useSphere
        ? fromLocalToLngLat(anchorPx.x * SPHERE_ANCHOR_SCALE, anchorPx.y * SPHERE_ANCHOR_SCALE)
        : fromLocalToLngLat(anchorPx.x, anchorPx.y);
      const cluster = st.cluster;
      // Use clusterPinScale for snapped single pins too so shared hex spacing is strictly respected.
      const pinScale = tier.clusterPinScale;

      let transformOffset = null;
      let projectPinRel;
      if (useSphere) {
        const anchorVec = lngLatToUnitVec(anchorLngLat[0], anchorLngLat[1]);
        const anchorBasis = buildTangentBasis(anchorVec.ux, anchorVec.uy, anchorVec.uz);
        transformOffset = (dx, dy) =>
          dx === 0 && dy === 0
            ? { dx: 0, dy: 0 }
            : parallelTransportOffset(basis, anchorVec, anchorBasis, dx, dy);
        projectPinRel = (pin) => {
          const dux = pin.ux - anchorVec.ux;
          const duy = pin.uy - anchorVec.uy;
          const duz = pin.uz - anchorVec.uz;
          return {
            x:
              (dux * anchorBasis.ex + duy * anchorBasis.ey + duz * anchorBasis.ez) *
              globeRadiusPx,
            y:
              -(dux * anchorBasis.nx + duy * anchorBasis.ny + duz * anchorBasis.nz) *
              globeRadiusPx,
          };
        };
      } else {
        projectPinRel = (pin) => ({
          x: (pin.wx - cluster.cx) * coordScale,
          y: (pin.wy - cluster.cy) * coordScale,
        });
      }

      emitClusterFromSlots(
        cluster,
        anchorLngLat,
        st.claimedCells,
        st.anchorCell,
        pinScale,
        projectPinRel,
        transformOffset
      );
    }
  });

  return { nodes, pinMembership, slotMap, visibleKeys };
};
