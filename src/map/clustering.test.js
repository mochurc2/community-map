import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PIN_DIAMETER,
  CLUSTER_ZOOM_STEP,
  CLUSTER_ZOOM_HYSTERESIS,
  GLOBE_CLUSTER_MAX_ZOOM,
} from "../mapConstants.js";
import {
  quantizeZoom,
  getZoomTier,
  projectToWorldPx,
  lngLatToUnitVec,
  buildDeterministicClusters,
} from "./clustering.js";
import { layoutClustersOnHexLattice, formatBadgeCount } from "./honeycombLayout.js";
import { resolveClusterCityLabel } from "./clusterCity.js";
import { computeDeclutteredLabels } from "./labelDeclutter.js";
import { PinSnapTracker } from "./pinAnimator.js";
import {
  createOffsetTransform,
  transformNodeOffset,
  shortestBearingDelta,
} from "./screenOffset.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const loadTestPath = path.resolve(__dirname, "../../load_test.csv");

function loadCsvPins() {
  const raw = fs.readFileSync(loadTestPath, "utf8");
  const lines = raw.trim().split(/\r?\n/);
  const headers = lines[0].split(",");
  const idIdx = headers.indexOf("id");
  const latIdx = headers.indexOf("lat");
  const lngIdx = headers.indexOf("lng");
  const iconIdx = headers.indexOf("icon");

  const pins = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cols = line.split(",");
    const lat = Number(cols[latIdx]);
    const lng = Number(cols[lngIdx]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    pins.push({
      id: cols[idIdx],
      lat,
      lng,
      icon: cols[iconIdx] || "🙂",
      nickname: `User${i}`,
      age: 20 + (i % 40),
      __kind: "approved",
      __order: i - 1,
      __key: `approved-${cols[idIdx]}`,
    });
  }
  return pins;
}

// Synthetic dense Northeast US / Great Lakes corridor mirroring Screenshots 1 & 2.
function buildNortheastCorridorPins() {
  const metros = [
    { name: "Boston", lat: 42.3601, lng: -71.0589, count: 16 },
    { name: "NYC", lat: 40.7128, lng: -74.006, count: 38 },
    { name: "Philly", lat: 39.9526, lng: -75.1652, count: 14 },
    { name: "DC", lat: 38.9072, lng: -77.0369, count: 18 },
    { name: "Pittsburgh", lat: 40.4406, lng: -79.9959, count: 9 },
    { name: "Cleveland", lat: 41.4993, lng: -81.6944, count: 8 },
    { name: "Detroit", lat: 42.3314, lng: -83.0458, count: 12 },
    { name: "Toronto", lat: 43.6532, lng: -79.3832, count: 18 },
    { name: "Chicago", lat: 41.8781, lng: -87.6298, count: 22 },
    { name: "Minneapolis", lat: 44.9778, lng: -93.265, count: 10 },
  ];

  const pins = [];
  let seq = 0;
  for (const metro of metros) {
    for (let k = 0; k < metro.count; k += 1) {
      // Deterministic spiral spread around metro center (~0.35 deg radius).
      const angle = k * 2.399963229728653; // golden angle
      const r = 0.04 + Math.sqrt(k / metro.count) * 0.35;
      const lat = metro.lat + Math.sin(angle) * r * 0.72;
      const lng = metro.lng + Math.cos(angle) * r;
      seq += 1;
      pins.push({
        id: `ne-${seq}`,
        lat,
        lng,
        icon: "✂️",
        nickname: `${metro.name}${k}`,
        age: 25,
        __kind: "approved",
        __order: seq - 1,
        __key: `approved-ne-${seq}`,
      });
    }
  }
  return pins;
}

function getScreenPosition(node, zoomBucket, projection) {
  const worldSize = 512 * Math.pow(2, zoomBucket);
  if (projection === "globe" && zoomBucket < 5.5) {
    const globeR = worldSize / (2 * Math.PI);
    const v = lngLatToUnitVec(node.anchorLngLat[0], node.anchorLngLat[1]);
    return { x: v.ux * globeR + node.dx, y: v.uy * globeR + node.dy, v, globeR };
  }
  const p = projectToWorldPx(node.anchorLngLat[0], node.anchorLngLat[1], worldSize);
  return { x: p.wx + node.dx, y: p.wy + node.dy };
}

function assertNodeAccounting(nodes, totalPins, label) {
  let sum = 0;
  for (const node of nodes) {
    if (node.isBadge) {
      assert.ok(node.hiddenCount >= 1, `${label}: badge hiddenCount must be >= 1`);
      assert.notEqual(
        node.badgeText,
        "+1",
        `${label}: badge must never show '+1' (size=${node.clusterSize})`
      );
      sum += node.hiddenCount;
    } else {
      sum += 1;
    }
  }
  assert.equal(sum, totalPins, `${label}: exact pin accounting mismatch`);
}

function assertNoOverlaps(nodes, zoomBucket, projection, label) {
  const tier = getZoomTier(zoomBucket, projection);
  const worldSize = 512 * Math.pow(2, zoomBucket);
  const useSphere = projection === "globe" && zoomBucket < GLOBE_CLUSTER_MAX_ZOOM;
  const globeR = worldSize / (2 * Math.PI);
  const hexSpacing = PIN_DIAMETER * tier.clusterPinScale + 3.5;

  const positions = nodes.map((node) => {
    if (useSphere) {
      const v = lngLatToUnitVec(node.anchorLngLat[0], node.anchorLngLat[1]);
      return { node, v };
    }
    const p = projectToWorldPx(node.anchorLngLat[0], node.anchorLngLat[1], worldSize);
    return { node, x: p.wx + node.dx, y: p.wy + node.dy };
  });

  for (let i = 0; i < positions.length; i += 1) {
    for (let j = i + 1; j < positions.length; j += 1) {
      const a = positions[i];
      const b = positions[j];
      let dist;
      if (useSphere) {
        const chord = Math.hypot(a.v.ux - b.v.ux, a.v.uy - b.v.uy, a.v.uz - b.v.uz);
        const anchorDist = chord * globeR;
        if (anchorDist > 260) continue;
        // Midpoint tangent projection combining anchor positions + local screen offsets.
        const mx = a.v.ux + b.v.ux;
        const my = a.v.uy + b.v.uy;
        const mz = a.v.uz + b.v.uz;
        const ml = Math.hypot(mx, my, mz) || 1;
        const gx = mx / ml;
        const gy = my / ml;
        const gz = mz / ml;
        const eLen = Math.hypot(-gy, gx) || 1;
        const ex = -gy / eLen;
        const ey = gx / eLen;
        const nx = -gz * ey;
        const ny = gz * ex;
        const nz = gx * ey - gy * ex;
        const dx = (b.v.ux - a.v.ux) * globeR;
        const dy = (b.v.uy - a.v.uy) * globeR;
        const dz = (b.v.uz - a.v.uz) * globeR;
        const rx = dx * ex + dy * ey + b.node.dx - a.node.dx;
        const ry = -(dx * nx + dy * ny + dz * nz) + b.node.dy - a.node.dy;
        dist = Math.hypot(rx, ry);
      } else {
        dist = Math.hypot(a.x - b.x, a.y - b.y);
      }

      const bothSingle = a.node.clusterSize === 1 && b.node.clusterSize === 1;
      const minAllowed = useSphere
        ? (bothSingle ? Math.min(hexSpacing, PIN_DIAMETER * tier.singlePinScale) : hexSpacing) * 0.85
        : bothSingle
          ? Math.min(hexSpacing, PIN_DIAMETER * tier.singlePinScale) * 0.88
          : hexSpacing * 0.88;

      assert.ok(
        dist >= minAllowed,
        `${label} (z=${zoomBucket}, ${projection}): overlap between ${a.node.key} and ${b.node.key} dist=${dist.toFixed(2)} < ${minAllowed.toFixed(2)}`
      );
    }
  }
}

test("quantizeZoom hysteresis is stable and deterministic", () => {
  // Floor-aligned buckets with step=0.40, hysteresis=0.04 from minZoom=2:
  // Buckets: 2.0, 2.4, 2.8, 3.2, 3.6, ...
  assert.equal(quantizeZoom(3.3, null, 2, 17), 3.2);
  // Stays at 3.2 while in [3.16, 3.64)
  assert.equal(quantizeZoom(3.18, 3.2, 2, 17), 3.2);
  assert.equal(quantizeZoom(3.62, 3.2, 2, 17), 3.2);
  // Exits hysteresis band -> snaps to floor bucket
  assert.equal(quantizeZoom(3.65, 3.2, 2, 17), 3.6);
  assert.equal(quantizeZoom(3.15, 3.2, 2, 17), 2.8);
});

test("formatBadgeCount formats overflow and bare counts cleanly", () => {
  assert.equal(formatBadgeCount(12, true), "+12");
  assert.equal(formatBadgeCount(12, false), "12");
  assert.equal(formatBadgeCount(1250, true), "+1.3k");
  assert.equal(formatBadgeCount(12000, true), "+12k");
});

test("determinism across repeated calls and reversed pin order", () => {
  const pins = loadCsvPins();
  const reversed = [...pins].reverse();
  const zoomBuckets = [2.0, 3.2, 4.4, 5.6, 8.0, 12.0];

  for (const z of zoomBuckets) {
    const c1 = buildDeterministicClusters(pins, z, "mercator");
    const c2 = buildDeterministicClusters(reversed, z, "mercator");
    const l1 = layoutClustersOnHexLattice(c1);
    const l2 = layoutClustersOnHexLattice(c2);

    assert.equal(c1.length, c2.length, `cluster count differs at z=${z}`);
    assert.deepEqual(
      c1.map((c) => `${c.seedPinKey}:${c.pins.length}`).sort(),
      c2.map((c) => `${c.seedPinKey}:${c.pins.length}`).sort(),
      `cluster seeds differ at z=${z}`
    );
    assert.deepEqual(
      l1.nodes.map((n) => `${n.key}:${n.dx.toFixed(2)}:${n.dy.toFixed(2)}`).sort(),
      l2.nodes.map((n) => `${n.key}:${n.dx.toFixed(2)}:${n.dy.toFixed(2)}`).sort(),
      `layouts differ at z=${z}`
    );
  }
});

test("Northeast corridor avoids mega-cluster collapse and respects tier caps", () => {
  const pins = buildNortheastCorridorPins();

  for (const z of [4.4, 5.6]) {
    const tier = getZoomTier(z);
    const clusters = buildDeterministicClusters(pins, z, "mercator");
    const { nodes } = layoutClustersOnHexLattice(clusters);

    assert.ok(
      clusters.length >= 6,
      `expected >= 6 distinct metro clusters at z=${z}, got ${clusters.length}`
    );
    assertNodeAccounting(nodes, pins.length, `NE corridor z=${z}`);
    assertNoOverlaps(nodes, z, "mercator", "NE corridor");

    const countBySeed = new Map();
    for (const node of nodes) {
      countBySeed.set(
        node.clusterSeedKey,
        (countBySeed.get(node.clusterSeedKey) || 0) + 1
      );
    }
    for (const [seed, count] of countBySeed) {
      assert.ok(
        count <= tier.maxSlots,
        `cluster ${seed} at z=${z} rendered ${count} nodes > maxSlots ${tier.maxSlots}`
      );
    }
  }
});

test("load_test.csv invariants across zoom 2.0..15.0 (mercator)", () => {
  const pins = loadCsvPins();
  assert.ok(pins.length >= 250, `expected >= 250 CSV pins, got ${pins.length}`);

  for (let z = 2.0; z <= 15.0; z = Math.round((z + 0.8) * 100) / 100) {
    const clusters = buildDeterministicClusters(pins, z, "mercator");
    const { nodes, pinMembership } = layoutClustersOnHexLattice(clusters);

    assert.equal(pinMembership.size, pins.length, `pinMembership mismatch at z=${z}`);
    assertNodeAccounting(nodes, pins.length, `load_test z=${z}`);
    assertNoOverlaps(nodes, z, "mercator", "load_test");
  }
});

test("globe low-zoom safety and exact accounting", () => {
  const pins = loadCsvPins();
  for (const z of [2.4, 3.2, 4.4]) {
    const clusters = buildDeterministicClusters(pins, z, "globe");
    const { nodes, pinMembership } = layoutClustersOnHexLattice(clusters);

    assert.equal(pinMembership.size, pins.length, `globe membership mismatch at z=${z}`);
    assertNodeAccounting(nodes, pins.length, `globe z=${z}`);
    for (const node of nodes) {
      assert.ok(Number.isFinite(node.anchorLngLat[0]), "anchor lng finite");
      assert.ok(Number.isFinite(node.anchorLngLat[1]), "anchor lat finite");
      const pos = getScreenPosition(node, z, "globe");
      assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y), "screen pos finite");
    }
    assertNoOverlaps(nodes, z, "globe", "load_test globe");
  }
});

test("label declutter does not leave phantom opposite-side boxes", () => {
  // Pin A gets a right label; Pin B sits far enough right of A's circle but
  // near the left side of A where A's rejected left-side box would have been.
  const pinA = {
    node: {
      key: "a",
      isBadge: false,
      clusterSize: 1,
      scale: 1,
      sortOrder: 0,
      labelText: "Alice\n28 · W",
      anchorLngLat: [0, 0],
      dx: 0,
      dy: 0,
    },
    x: 400,
    y: 300,
  };
  const pinB = {
    node: {
      key: "b",
      isBadge: false,
      clusterSize: 1,
      scale: 1,
      sortOrder: 1,
      labelText: "Bob\n30 · M",
      anchorLngLat: [0, 0],
      dx: 0,
      dy: 0,
    },
    x: 260,
    y: 300,
  };

  // Pin C sits directly to the right of Pin B, so Pin B MUST place on its left
  // (which only collides with A's rejected left box if phantom boxes were stored).
  const pinC = {
    node: {
      key: "c",
      isBadge: false,
      clusterSize: 1,
      scale: 1,
      sortOrder: 2,
      labelText: "Cara\n27 · W",
      anchorLngLat: [0, 0],
      dx: 0,
      dy: 0,
    },
    x: 315,
    y: 300,
  };

  const labels = computeDeclutteredLabels(
    [pinA, pinB, pinC],
    { width: 800, height: 600 },
    null
  );
  const labelA = labels.find((l) => l.pinKey === "a");
  const labelB = labels.find((l) => l.pinKey === "b");
  assert.ok(labelA, "Pin A should be labeled");
  assert.equal(labelA.side, "right");
  assert.ok(labelB, "Pin B should be labeled on the left without phantom box collision");
  assert.equal(labelB.side, "left");
});

test("PinSnapTracker animates merge/split and decays cleanly", () => {
  const tracker = new PinSnapTracker();
  const project = ([lng, lat]) => ({ x: lng * 10, y: lat * 10 });

  tracker.recordLive("p1", 100, 100, 1, 1);
  const prevNodes = [
    { key: "p1", isBadge: false, anchorLngLat: [10, 10], dx: 0, dy: 0, scale: 1 },
  ];
  const nextNodes = [
    { key: "cluster-badge-1", isBadge: true, anchorLngLat: [12, 10], dx: 0, dy: 0, scale: 0.9 },
  ];
  const nextMembership = new Map([["p1", [12, 10]]]);

  const { exitingNodes } = tracker.reconcile(
    prevNodes,
    nextNodes,
    nextMembership,
    project,
    1000,
    { animate: true, reducedMotion: false, bounds: { width: 800, height: 600 } }
  );

  assert.equal(exitingNodes.length, 1);
  const mid = tracker.sample(exitingNodes[0].key, 1, 1050);
  assert.equal(mid.active, true);
  assert.ok(mid.opacity > 0 && mid.opacity < 1);

  const end = tracker.sample(exitingNodes[0].key, 1, 1200);
  assert.equal(end.active, false);
  assert.equal(end.opacity, 0);
});

test("PinSnapTracker does not inject snap lag from camera movement on unchanged pins", () => {
  const tracker = new PinSnapTracker();
  const prevNodes = [
    { key: "isolated", isBadge: false, anchorLngLat: [10, 20], dx: 0, dy: 0, scale: 1 },
    { key: "moved", isBadge: false, anchorLngLat: [10, 20], dx: 0, dy: 0, scale: 1 },
  ];
  // Simulate live positions recorded under an older camera frame.
  tracker.recordLive("isolated", 100, 200, 1, 1);
  tracker.recordLive("moved", 100, 200, 1, 1);

  // Camera panned by +500px,+300px and zoomed by 1.5x during reconcile.
  const newCameraProject = ([lng, lat]) => ({
    x: lng * 15 + 500,
    y: lat * 15 + 300,
  });
  const nextNodes = [
    { key: "isolated", isBadge: false, anchorLngLat: [10, 20], dx: 0, dy: 0, scale: 1 },
    { key: "moved", isBadge: false, anchorLngLat: [12, 20], dx: 18, dy: -6, scale: 1 },
  ];

  tracker.reconcile(
    prevNodes,
    nextNodes,
    new Map([
      ["isolated", [10, 20]],
      ["moved", [12, 20]],
    ]),
    newCameraProject,
    1000,
    { animate: true, reducedMotion: false, bounds: { width: 1200, height: 800 } }
  );

  // Unchanged isolated pin must have zero snap offset despite huge camera shift.
  const isolatedSample = tracker.sample("isolated", 1, 1000);
  assert.equal(isolatedSample.active, false);
  assert.equal(isolatedSample.dx, 0);
  assert.equal(isolatedSample.dy, 0);

  // Pin whose cluster anchor/offset actually changed MUST still animate.
  const movedSample = tracker.sample("moved", 1, 1000);
  assert.equal(movedSample.active, true);
  assert.equal(movedSample.dx, -48); // (10*15+500) - (12*15+500+18)
  assert.equal(movedSample.dy, 6);   // (20*15+300) - (20*15+300-6)
});

test("performance benchmark: 300 pins cluster + layout averages < 10ms", () => {
  const pins = loadCsvPins();
  const zooms = [2.4, 3.2, 4.0, 4.8, 5.6, 6.8, 8.0, 10.0, 12.0];
  // Warm up JIT.
  for (const z of zooms) {
    const c = buildDeterministicClusters(pins, z, "mercator");
    layoutClustersOnHexLattice(c);
  }

  const start = performance.now();
  const rounds = 5;
  for (let r = 0; r < rounds; r += 1) {
    for (const z of zooms) {
      const c = buildDeterministicClusters(pins, z, "mercator");
      layoutClustersOnHexLattice(c);
    }
  }
  const elapsed = performance.now() - start;
  const avgMs = elapsed / (rounds * zooms.length);
  console.log(`[benchmark] 300 pins avg cluster+layout: ${avgMs.toFixed(2)}ms`);
  assert.ok(avgMs < 10, `expected avg < 10ms, got ${avgMs.toFixed(2)}ms`);
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function build700RealisticPins() {
  const rng = mulberry32(20261220);
  const hubs = [
    // US Northeast & Mid-Atlantic (185)
    { lat: 40.7128, lng: -74.006, count: 58 },
    { lat: 38.9072, lng: -77.0369, count: 20 },
    { lat: 39.2904, lng: -76.6122, count: 10 },
    { lat: 39.9526, lng: -75.1652, count: 24 },
    { lat: 42.3601, lng: -71.0589, count: 20 },
    { lat: 41.824, lng: -71.4128, count: 6 },
    { lat: 40.4406, lng: -79.9959, count: 10 },
    { lat: 42.8864, lng: -78.8784, count: 6 },
    { lat: 43.1566, lng: -77.6088, count: 3 },
    { lat: 37.5407, lng: -77.436, count: 7 },
    { lat: 36.8508, lng: -76.2859, count: 5 },
    { lat: 42.6526, lng: -73.7562, count: 5 },
    { lat: 41.7658, lng: -72.6734, count: 5 },
    { lat: 40.6084, lng: -75.4902, count: 6 },
    // US Midwest & Great Lakes (115)
    { lat: 41.8781, lng: -87.6298, count: 26 },
    { lat: 43.0389, lng: -87.9065, count: 8 },
    { lat: 43.6532, lng: -79.3832, count: 26 },
    { lat: 42.3314, lng: -83.0458, count: 18 },
    { lat: 45.5017, lng: -73.5673, count: 11 },
    { lat: 45.4215, lng: -75.6972, count: 5 },
    { lat: 41.4993, lng: -81.6944, count: 5 },
    { lat: 39.9612, lng: -82.9988, count: 4 },
    { lat: 39.1031, lng: -84.512, count: 3 },
    { lat: 44.9778, lng: -93.265, count: 9 },
    // US South & Southwest (90)
    { lat: 32.7767, lng: -96.797, count: 10 },
    { lat: 29.7604, lng: -95.3698, count: 10 },
    { lat: 30.2672, lng: -97.7431, count: 8 },
    { lat: 25.7617, lng: -80.1918, count: 10 },
    { lat: 27.9506, lng: -82.4572, count: 6 },
    { lat: 28.5383, lng: -81.3792, count: 6 },
    { lat: 33.749, lng: -84.388, count: 18 },
    { lat: 36.1627, lng: -86.7816, count: 5 },
    { lat: 35.2271, lng: -80.8431, count: 5 },
    { lat: 35.7796, lng: -78.6382, count: 4 },
    { lat: 29.9511, lng: -90.0715, count: 4 },
    { lat: 39.7392, lng: -104.9903, count: 4 },
    // US West Coast & Pacific NW (95)
    { lat: 34.0522, lng: -118.2437, count: 26 },
    { lat: 32.7157, lng: -117.1611, count: 10 },
    { lat: 37.7749, lng: -122.4194, count: 28 },
    { lat: 47.6062, lng: -122.3321, count: 11 },
    { lat: 45.5152, lng: -122.6784, count: 7 },
    { lat: 49.2827, lng: -123.1207, count: 6 },
    { lat: 33.4484, lng: -112.074, count: 4 },
    { lat: 36.1699, lng: -115.1398, count: 3 },
    // Europe (145)
    { lat: 51.5074, lng: -0.1278, count: 36 },
    { lat: 48.8566, lng: 2.3522, count: 24 },
    { lat: 52.52, lng: 13.405, count: 20 },
    { lat: 52.3676, lng: 4.9041, count: 11 },
    { lat: 50.8503, lng: 4.3517, count: 7 },
    { lat: 53.4808, lng: -2.2426, count: 7 },
    { lat: 55.9533, lng: -3.1883, count: 5 },
    { lat: 48.1351, lng: 11.582, count: 5 },
    { lat: 50.1109, lng: 8.6821, count: 4 },
    { lat: 47.3769, lng: 8.5417, count: 3 },
    { lat: 40.4168, lng: -3.7038, count: 5 },
    { lat: 41.3874, lng: 2.1686, count: 4 },
    { lat: 38.7223, lng: -9.1393, count: 3 },
    { lat: 41.9028, lng: 12.4964, count: 3 },
    { lat: 45.4642, lng: 9.19, count: 2 },
    { lat: 48.2082, lng: 16.3738, count: 2 },
    { lat: 59.3293, lng: 18.0686, count: 2 },
    { lat: 55.6761, lng: 12.5683, count: 1 },
    { lat: 52.2297, lng: 21.0122, count: 1 },
    // Rest of World (40)
    { lat: -33.8688, lng: 151.2093, count: 8 },
    { lat: -37.8136, lng: 144.9631, count: 6 },
    { lat: 35.6762, lng: 139.6503, count: 6 },
    { lat: 34.6937, lng: 135.5023, count: 3 },
    { lat: 37.5665, lng: 126.978, count: 3 },
    { lat: -23.5505, lng: -46.6333, count: 3 },
    { lat: 19.4326, lng: -99.1332, count: 3 },
    { lat: -34.6037, lng: -58.3816, count: 2 },
    { lat: -33.9249, lng: 18.4241, count: 2 },
    { lat: -36.8485, lng: 174.7633, count: 2 },
    { lat: 1.3521, lng: 103.8198, count: 2 },
  ];
  const rural = [
    [44.4759, -73.2121], [43.6591, -70.2568], [44.8012, -68.7778], [43.0481, -76.1474],
    [42.444, -76.5019], [42.1292, -80.0851], [38.3498, -81.6326], [37.271, -79.9414],
    [44.5133, -88.0133], [43.0731, -89.4012], [41.5868, -93.625], [41.2565, -95.9345],
    [39.0997, -94.5786], [38.627, -90.1994], [39.7684, -86.1581], [38.2527, -85.7585],
    [38.0406, -84.5037], [35.9606, -83.9207], [32.0809, -81.0912], [32.7765, -79.9311],
    [40.7608, -111.891], [43.615, -116.2023], [35.0844, -106.6504], [44.6488, -63.5752],
    [46.8139, -71.208], [53.3498, -6.2603], [59.9139, 10.7522], [60.1699, 24.9384],
    [50.0755, 14.4378], [47.4979, 19.0402],
  ];

  const pins = [];
  let seq = 0;
  for (const hub of hubs) {
    for (let k = 0; k < hub.count; k += 1) {
      const isCore = rng() < 0.65;
      const radius = isCore ? 0.02 + rng() * 0.14 : 0.16 + rng() * 0.39;
      const angle = rng() * Math.PI * 2;
      seq += 1;
      pins.push({
        id: -(1000 + seq),
        lat: Number((hub.lat + Math.sin(angle) * radius * 0.72).toFixed(4)),
        lng: Number((hub.lng + Math.cos(angle) * radius).toFixed(4)),
        icon: "✂️",
        nickname: `Pin${seq}`,
        age: 19 + (seq % 46),
        __kind: "approved",
        __order: seq - 1,
        __key: `approved-${-(1000 + seq)}`,
      });
    }
  }
  for (const [lat, lng] of rural) {
    seq += 1;
    pins.push({
      id: -(1000 + seq),
      lat: Number((lat + (rng() - 0.5) * 0.08).toFixed(4)),
      lng: Number((lng + (rng() - 0.5) * 0.08).toFixed(4)),
      icon: "💈",
      nickname: `Rural${seq}`,
      age: 22 + (seq % 40),
      __kind: "approved",
      __order: seq - 1,
      __key: `approved-${-(1000 + seq)}`,
    });
  }
  return pins;
}

test("700-pin Mercator full zoom sweep (z=2.0..15.0, step 0.4) invariants", () => {
  const pins = build700RealisticPins();
  assert.equal(pins.length, 700);

  for (let z = 2.0; z <= 15.0; z = Math.round((z + 0.4) * 100) / 100) {
    const clusters = buildDeterministicClusters(pins, z, "mercator");
    const { nodes, pinMembership } = layoutClustersOnHexLattice(clusters);

    assert.equal(pinMembership.size, 700, `membership mismatch at z=${z}`);
    assertNodeAccounting(nodes, 700, `700-pin z=${z}`);
    assertNoOverlaps(nodes, z, "mercator", "700-pin");
  }
});

test("700-pin Globe low-zoom sweep invariants (compact per-cluster offsets, no overhang, distinct EU metros)", () => {
  const pins = build700RealisticPins();
  for (const z of [2.0, 2.4, 3.2, 4.0, 4.8]) {
    const tier = getZoomTier(z, "globe");
    const worldSize = 512 * Math.pow(2, z);
    const globeR = worldSize / (2 * Math.PI);
    const hexSpacing = PIN_DIAMETER * tier.clusterPinScale + 3.5;
    const isSphere = z < GLOBE_CLUSTER_MAX_ZOOM;

    const clusters = buildDeterministicClusters(pins, z, "globe");
    const clusterBySeed = new Map(clusters.map((c) => [c.seedPinKey, c]));
    const { nodes, pinMembership } = layoutClustersOnHexLattice(clusters);

    assert.equal(pinMembership.size, 700, `globe membership mismatch at z=${z}`);
    assertNodeAccounting(nodes, 700, `700-pin globe z=${z}`);

    const badges = [];
    for (const node of nodes) {
      assert.ok(Number.isFinite(node.anchorLngLat[0]), "anchor lng finite");
      assert.ok(Number.isFinite(node.anchorLngLat[1]), "anchor lat finite");

      // Local hex offsets stay tightly bounded to each cluster's own anchor (never 250px overhangs).
      const maxOffset = tier.maxRing * hexSpacing + 2;
      const offsetLen = Math.hypot(node.dx, node.dy);
      assert.ok(
        offsetLen <= maxOffset,
        `globe node ${node.key} at z=${z} offset ${offsetLen.toFixed(1)} > max ${maxOffset.toFixed(1)}`
      );

      if (isSphere) {
        const cluster = clusterBySeed.get(node.clusterSeedKey);
        if (cluster) {
          const vn = lngLatToUnitVec(node.anchorLngLat[0], node.anchorLngLat[1]);
          const vc = lngLatToUnitVec(cluster.anchorLngLat[0], cluster.anchorLngLat[1]);
          const dot = Math.max(-1, Math.min(1, vn.ux * vc.ux + vn.uy * vc.uy + vn.uz * vc.uz));
          const angleDeg = (Math.acos(dot) * 180) / Math.PI;
          assert.ok(
            angleDeg <= 14,
            `globe node ${node.key} at z=${z} drifted ${angleDeg.toFixed(1)}deg from its cluster anchor`
          );
        }
      }

      if (node.isBadge) badges.push(node);
    }

    if (isSphere) {
      // No two badged cluster centers should directly kiss on whole-Earth Globe.
      for (let i = 0; i < badges.length; i += 1) {
        for (let j = i + 1; j < badges.length; j += 1) {
          const va = lngLatToUnitVec(badges[i].anchorLngLat[0], badges[i].anchorLngLat[1]);
          const vb = lngLatToUnitVec(badges[j].anchorLngLat[0], badges[j].anchorLngLat[1]);
          const chord = Math.hypot(va.ux - vb.ux, va.uy - vb.uy, va.uz - vb.uz);
          const arcPx = 2 * Math.asin(Math.min(1, chord / 2)) * globeR;
          assert.ok(
            arcPx >= hexSpacing * 1.65,
            `globe z=${z}: badges ${badges[i].key} and ${badges[j].key} too close (${arcPx.toFixed(1)} < ${(hexSpacing * 1.65).toFixed(1)})`
          );
        }
      }
    } else {
      // Regional Globe zooms (e.g., Europe screenshot at z=4.0..4.8) must keep EU metros distinct.
      const euClusters = clusters.filter((c) => {
        const [lng, lat] = c.anchorLngLat;
        return lat >= 36 && lat <= 60 && lng >= -10 && lng <= 25;
      });
      assert.ok(
        euClusters.length >= 6,
        `expected >= 6 distinct EU clusters at globe z=${z}, got ${euClusters.length}`
      );
    }

    assertNoOverlaps(nodes, z, "globe", "700-pin globe");
    console.log(
      `[globe 700-pin z=${z.toFixed(1)}] clusters=${clusters.length} nodes=${nodes.length} badges=${badges.length} mode=${isSphere ? "sphere" : "mercator"}`
    );
  }
});

test("700-pin Northeast corridor keeps metros distinct at z=4.4 and z=5.6", () => {
  const pins = build700RealisticPins();
  for (const z of [4.4, 5.6]) {
    const clusters = buildDeterministicClusters(pins, z, "mercator");
    const neClusters = clusters.filter((c) => {
      const [lng, lat] = c.anchorLngLat;
      return lat >= 36.5 && lat <= 46.0 && lng >= -94.0 && lng <= -70.0;
    });
    assert.ok(
      neClusters.length >= 8,
      `expected >= 8 distinct NE/Midwest clusters at z=${z}, got ${neClusters.length}`
    );
  }
});

test("700-pin dev-dummy-pins.json validation (if present on disk)", () => {
  const devDummyPath = path.resolve(__dirname, "../../public/dev-dummy-pins.json");
  if (!fs.existsSync(devDummyPath)) return;
  const raw = JSON.parse(fs.readFileSync(devDummyPath, "utf8"));
  assert.equal(raw.length, 700, "public/dev-dummy-pins.json should contain 700 pins");
  const pins = raw.map((p, i) => ({
    ...p,
    __kind: "approved",
    __order: i,
    __key: `approved-${p.id}`,
  }));
  const clusters = buildDeterministicClusters(pins, 3.2, "mercator");
  const { nodes } = layoutClustersOnHexLattice(clusters);
  assertNodeAccounting(nodes, 700, "dev-dummy-pins z=3.2");
  assertNoOverlaps(nodes, 3.2, "mercator", "dev-dummy-pins");
});

test("performance benchmark: 700 pins cluster + layout averages < 15ms", () => {
  const pins = build700RealisticPins();
  const zooms = [2.4, 3.2, 4.0, 4.8, 5.6, 6.8, 8.0, 10.0, 12.0];
  // Warm up JIT.
  for (const z of zooms) {
    const c = buildDeterministicClusters(pins, z, "mercator");
    layoutClustersOnHexLattice(c);
  }

  const rounds = 5;
  let totalElapsed = 0;
  for (const z of zooms) {
    const start = performance.now();
    let lastClusters;
    let lastNodes;
    for (let r = 0; r < rounds; r += 1) {
      lastClusters = buildDeterministicClusters(pins, z, "mercator");
      lastNodes = layoutClustersOnHexLattice(lastClusters).nodes;
    }
    const ms = (performance.now() - start) / rounds;
    totalElapsed += ms;
    const badges = lastNodes.filter((n) => n.isBadge).length;
    console.log(
      `[700-pin z=${z.toFixed(1)}] clusters=${lastClusters.length} nodes=${lastNodes.length} badges=${badges} avg=${ms.toFixed(2)}ms`
    );
  }
  const avgMs = totalElapsed / zooms.length;
  console.log(`[benchmark] 700 pins avg cluster+layout: ${avgMs.toFixed(2)}ms`);
  assert.ok(avgMs < 15, `expected avg < 15ms, got ${avgMs.toFixed(2)}ms`);
});

test("East newcomer snaps to East side without moving existing 7 cluster pins", () => {
  // 1 center pin + 6 pins evenly spaced in a ring around (40, -74).
  const basePins = [
    { id: "c0", lat: 40.0, lng: -74.0, icon: "🙂", __kind: "approved", __order: 0, __key: "approved-c0" },
  ];
  for (let i = 0; i < 6; i += 1) {
    const a = (i * Math.PI) / 3;
    basePins.push({
      id: `r${i}`,
      lat: 40.0 + Math.sin(a) * 0.08,
      lng: -74.0 + Math.cos(a) * 0.1,
      icon: "✂️",
      __kind: "approved",
      __order: i + 1,
      __key: `approved-r${i}`,
    });
  }

  const c1 = buildDeterministicClusters(basePins, 6.0, "mercator");
  assert.equal(c1.length, 1);
  const l1 = layoutClustersOnHexLattice(c1);

  const prevByKey = new Map(l1.nodes.map((n) => [n.key, n]));

  // Add an East newcomer slightly farther East.
  const nextPins = [
    ...basePins,
    { id: "east", lat: 40.0, lng: -73.84, icon: "🔥", __kind: "approved", __order: 7, __key: "approved-east" },
  ];
  const c2 = buildDeterministicClusters(nextPins, 6.0, "mercator");
  assert.equal(c2.length, 1);
  const l2 = layoutClustersOnHexLattice(c2, {
    prevSlotMap: l1.slotMap,
    prevVisibleKeys: l1.visibleKeys,
  });

  // All 7 existing pins keep their exact prior (dx, dy) slot (0px rearrangement).
  for (const oldNode of l1.nodes) {
    const nextNode = l2.nodes.find((n) => n.key === oldNode.key);
    assert.ok(nextNode, `existing pin ${oldNode.key} should remain visible`);
    assert.ok(
      Math.abs(nextNode.dx - oldNode.dx) < 0.01 && Math.abs(nextNode.dy - oldNode.dy) < 0.01,
      `existing pin ${oldNode.key} moved from (${oldNode.dx},${oldNode.dy}) to (${nextNode.dx},${nextNode.dy})`
    );
  }

  // New East pin lands on the East side (dx > 0, |angle| < 35°).
  const eastNode = l2.nodes.find((n) => n.key === "approved-east");
  assert.ok(eastNode, "new East pin should be rendered");
  assert.ok(eastNode.dx > 0, `expected east pin dx > 0, got ${eastNode.dx}`);
  const angleDeg = Math.abs((Math.atan2(eastNode.dy, eastNode.dx) * 180) / Math.PI);
  assert.ok(angleDeg < 35, `expected east pin angle < 35deg, got ${angleDeg.toFixed(1)}deg`);
  assert.equal(prevByKey.size, 7);
});

test("Cluster expansion preserves previously visible emojis and their slots", () => {
  // Dense 32-pin cluster at one metro.
  const pins = [];
  for (let i = 0; i < 32; i += 1) {
    const angle = i * 2.399963229728653;
    const r = 0.01 + Math.sqrt(i / 32) * 0.14;
    pins.push({
      id: `exp-${i}`,
      lat: 40.7128 + Math.sin(angle) * r * 0.72,
      lng: -74.006 + Math.cos(angle) * r,
      icon: "💈",
      __kind: "approved",
      __order: i,
      __key: `approved-exp-${i}`,
    });
  }

  const cLow = buildDeterministicClusters(pins, 3.85, "mercator");
  assert.equal(cLow.length, 1);
  const lLow = layoutClustersOnHexLattice(cLow);

  const cHigh = buildDeterministicClusters(pins, 5.5, "mercator");
  assert.equal(cHigh.length, 1);
  const lHigh = layoutClustersOnHexLattice(cHigh, {
    prevSlotMap: lLow.slotMap,
    prevVisibleKeys: lLow.visibleKeys,
  });

  // Every emoji visible in the tighter tier stays visible and in the same relative slot.
  for (const key of lLow.visibleKeys) {
    assert.ok(lHigh.visibleKeys.has(key), `pin ${key} should remain visible on zoom-in`);
    const prevSlot = lLow.slotMap.get(key);
    const nextSlot = lHigh.slotMap.get(key);
    assert.equal(nextSlot.dq, prevSlot.dq, `pin ${key} dq shifted`);
    assert.equal(nextSlot.dr, prevSlot.dr, `pin ${key} dr shifted`);
  }
});

test("PinSnapTracker glides seed-changed badges smoothly without duplicate ghost", () => {
  const tracker = new PinSnapTracker();
  const project = ([lng, lat]) => ({ x: lng * 100, y: lat * 100 });

  const prevNodes = [
    { key: "cluster-badge-old", isBadge: true, anchorLngLat: [10, 10], dx: 0, dy: 0, scale: 0.9 },
  ];
  const nextNodes = [
    { key: "cluster-badge-new", isBadge: true, anchorLngLat: [10.2, 10], dx: 0, dy: 0, scale: 0.92 },
  ];

  const { exitingNodes } = tracker.reconcile(
    prevNodes,
    nextNodes,
    new Map(),
    project,
    1000,
    { animate: true, reducedMotion: false, bounds: { width: 1400, height: 1200 } }
  );

  // Old badge was matched (20px away <= 65px), so NO fading ghost is spawned.
  assert.equal(exitingNodes.length, 0);
  const sample = tracker.sample("cluster-badge-new", 0.92, 1000);
  assert.equal(sample.active, true);
  assert.ok(Math.abs(sample.dx - -20) < 0.01, `expected dx -20, got ${sample.dx}`);
  assert.equal(sample.opacity, 1);
});

test("700-pin worst-case hysteresis bounds have no visual overlap with fixed pin spacing", () => {
  const pins = build700RealisticPins();
  const buckets = [2.4, 3.2, 4.0, 4.8, 5.6, 6.8, 8.8];

  for (const zb of buckets) {
    const tier = getZoomTier(zb);
    const clusters = buildDeterministicClusters(pins, zb, "mercator");

    // 1. Worst-case zoom-out before layout refresh (zb - hysteresis at layoutZoom = zb).
    {
      const zRender = zb - CLUSTER_ZOOM_HYSTERESIS;
      const worldSizeRender = 512 * Math.pow(2, zRender);
      const { nodes } = layoutClustersOnHexLattice(clusters, { layoutZoom: zb });
      const positions = nodes.map((node) => {
        const p = projectToWorldPx(node.anchorLngLat[0], node.anchorLngLat[1], worldSizeRender);
        return { node, x: p.wx + node.dx, y: p.wy + node.dy };
      });
      for (let i = 0; i < positions.length; i += 1) {
        for (let j = i + 1; j < positions.length; j += 1) {
          const a = positions[i];
          const b = positions[j];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          const minAllowed = PIN_DIAMETER * Math.min(a.node.scale, b.node.scale) * 0.92;
          assert.ok(
            dist >= minAllowed,
            `zb=${zb} zoomOut=${zRender.toFixed(2)}: overlap ${a.node.key} vs ${b.node.key} dist=${dist.toFixed(2)} < ${minAllowed.toFixed(2)} (tierScale=${tier.clusterPinScale})`
          );
        }
      }
    }

    // 2. Settled fractional zooms across the coarse bucket with layoutZoom = liveZoom.
    for (const dz of [0, 0.13, 0.26, 0.39]) {
      const liveZ = zb + dz;
      const worldSizeRender = 512 * Math.pow(2, liveZ);
      const { nodes } = layoutClustersOnHexLattice(clusters, { layoutZoom: liveZ });
      const positions = nodes.map((node) => {
        const p = projectToWorldPx(node.anchorLngLat[0], node.anchorLngLat[1], worldSizeRender);
        return { node, x: p.wx + node.dx, y: p.wy + node.dy };
      });
      for (let i = 0; i < positions.length; i += 1) {
        for (let j = i + 1; j < positions.length; j += 1) {
          const a = positions[i];
          const b = positions[j];
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          const minAllowed = PIN_DIAMETER * Math.min(a.node.scale, b.node.scale) * 0.92;
          assert.ok(
            dist >= minAllowed,
            `zb=${zb} liveZ=${liveZ.toFixed(2)}: overlap ${a.node.key} vs ${b.node.key} dist=${dist.toFixed(2)} < ${minAllowed.toFixed(2)} (tierScale=${tier.clusterPinScale})`
          );
        }
      }
    }
  }
});

test("700-pin Mercator keeps constant intra-cluster spacing and avoids carved holes around singles", () => {
  const pins = build700RealisticPins();

  for (let zb = 2.0; zb <= 7.6; zb = Math.round((zb + CLUSTER_ZOOM_STEP) * 100) / 100) {
    const clusters = buildDeterministicClusters(pins, zb, "mercator");
    const tier = clusters[0].tier;
    const hexSpacing = PIN_DIAMETER * tier.clusterPinScale + 3.5;

    for (const dz of [0, 0.2, 0.35]) {
      const liveZ = zb + dz;
      const { nodes } = layoutClustersOnHexLattice(clusters, { layoutZoom: liveZ });
      const byCluster = new Map();
      for (const node of nodes) {
        if (node.clusterSize < 3) continue;
        if (!byCluster.has(node.clusterSeedKey)) byCluster.set(node.clusterSeedKey, []);
        byCluster.get(node.clusterSeedKey).push(node);
      }

      let globalMinIntra = Infinity;
      for (const g of byCluster.values()) {
        if (g.length < 2) continue;
        for (let i = 0; i < g.length; i += 1) {
          let minIntra = Infinity;
          for (let j = 0; j < g.length; j += 1) {
            if (i === j) continue;
            const d = Math.hypot(g[i].dx - g[j].dx, g[i].dy - g[j].dy);
            if (d < minIntra) minIntra = d;
          }
          if (minIntra < globalMinIntra) globalMinIntra = minIntra;
          const onLattice =
            Math.abs(minIntra - hexSpacing) < 0.05 ||
            Math.abs(minIntra - hexSpacing * Math.sqrt(3)) < 0.05 ||
            Math.abs(minIntra - hexSpacing * 2) < 0.05;
          assert.ok(
            onLattice,
            `zb=${zb} liveZ=${liveZ.toFixed(2)}: intra-cluster spacing ${minIntra.toFixed(2)} not on hex lattice for hexSpacing ${hexSpacing.toFixed(2)}`
          );
        }
      }
      assert.ok(
        Math.abs(globalMinIntra - hexSpacing) < 0.05,
        `zb=${zb} liveZ=${liveZ.toFixed(2)}: min intra-cluster spacing ${globalMinIntra.toFixed(2)} != hexSpacing ${hexSpacing.toFixed(2)}`
      );
    }
  }

  // Confirm no carved holes / bogus badges around single pins at high zoom.
  const c68 = buildDeterministicClusters(pins, 6.8, "mercator");
  const l68 = layoutClustersOnHexLattice(c68, { layoutZoom: 6.8 });
  const badges68 = l68.nodes.filter((n) => n.isBadge).length;
  assert.ok(l68.nodes.length >= 660, `z=6.8 expected >= 660 nodes, got ${l68.nodes.length}`);
  assert.ok(badges68 <= 3, `z=6.8 expected <= 3 badges, got ${badges68}`);

  const c80 = buildDeterministicClusters(pins, 8.0, "mercator");
  const l80 = layoutClustersOnHexLattice(c80, { layoutZoom: 8.0 });
  const badges80 = l80.nodes.filter((n) => n.isBadge).length;
  assert.equal(l80.nodes.length, 700, `z=8.0 expected all 700 nodes, got ${l80.nodes.length}`);
  assert.equal(badges80, 0, `z=8.0 expected 0 badges, got ${badges80}`);
});

test("700-pin Globe whole-Earth removes forced moats and prevents hub starvation", () => {
  const pins = build700RealisticPins();

  for (const zb of [2.0, 2.4, 2.8, 3.2]) {
    const tier = getZoomTier(zb, "globe");
    const hexSpacing = PIN_DIAMETER * tier.clusterPinScale + 3.5;
    const clusters = buildDeterministicClusters(pins, zb, "globe");
    const clusterBySeed = new Map(clusters.map((c) => [c.seedPinKey, c]));

    for (const dz of [0, 0.25]) {
      const liveZ = zb + dz;
      const globeR = (512 * Math.pow(2, liveZ)) / (2 * Math.PI);
      const { nodes } = layoutClustersOnHexLattice(clusters, { layoutZoom: liveZ });

      assertNoOverlaps(nodes, liveZ, "globe", "700-pin globe no-moat");

      const bySeed = new Map();
      for (const node of nodes) {
        if (!bySeed.has(node.clusterSeedKey)) bySeed.set(node.clusterSeedKey, []);
        bySeed.get(node.clusterSeedKey).push(node);

        const cluster = clusterBySeed.get(node.clusterSeedKey);
        if (cluster) {
          const vn = lngLatToUnitVec(node.anchorLngLat[0], node.anchorLngLat[1]);
          const vc = lngLatToUnitVec(cluster.anchorLngLat[0], cluster.anchorLngLat[1]);
          const dot = Math.max(-1, Math.min(1, vn.ux * vc.ux + vn.uy * vc.uy + vn.uz * vc.uz));
          const angleDeg = (Math.acos(dot) * 180) / Math.PI;
          assert.ok(
            angleDeg <= 6,
            `globe zb=${zb} liveZ=${liveZ}: node ${node.key} drifted ${angleDeg.toFixed(2)}deg (> 6deg)`
          );
        }
      }

      for (const cluster of clusters) {
        if (cluster.pins.length >= 40) {
          const rendered = bySeed.get(cluster.seedPinKey)?.length || 0;
          assert.ok(
            rendered >= 4,
            `globe zb=${zb} liveZ=${liveZ}: major hub (${cluster.pins.length} pins) starved to ${rendered} slots`
          );
        }
      }

      if (zb >= 3.2 && dz === 0) {
        const multis = [...bySeed.values()].filter((arr) => arr[0].clusterSize >= 3);
        let minInterEdge = Infinity;
        for (let i = 0; i < multis.length; i += 1) {
          for (let j = i + 1; j < multis.length; j += 1) {
            for (const a of multis[i]) {
              const va = lngLatToUnitVec(a.anchorLngLat[0], a.anchorLngLat[1]);
              for (const b of multis[j]) {
                const vb = lngLatToUnitVec(b.anchorLngLat[0], b.anchorLngLat[1]);
                const chord = Math.hypot(va.ux - vb.ux, va.uy - vb.uy, va.uz - vb.uz);
                if (chord * globeR > 260) continue;
                const mx = va.ux + vb.ux;
                const my = va.uy + vb.uy;
                const mz = va.uz + vb.uz;
                const ml = Math.hypot(mx, my, mz) || 1;
                const gx = mx / ml;
                const gy = my / ml;
                const gz = mz / ml;
                const eLen = Math.hypot(-gy, gx) || 1;
                const ex = -gy / eLen;
                const ey = gx / eLen;
                const nx = -gz * ey;
                const ny = gz * ex;
                const nz = gx * ey - gy * ex;
                const dx = (vb.ux - va.ux) * globeR;
                const dy = (vb.uy - va.uy) * globeR;
                const dzv = (vb.uz - va.uz) * globeR;
                const d = Math.hypot(
                  dx * ex + dy * ey + b.dx - a.dx,
                  -(dx * nx + dy * ny + dzv * nz) + b.dy - a.dy
                );
                if (d < minInterEdge) minInterEdge = d;
              }
            }
          }
        }
        assert.ok(
          minInterEdge <= hexSpacing * 1.25,
          `globe zb=${zb}: expected touching clusters <= ${(hexSpacing * 1.25).toFixed(2)}, got ${minInterEdge.toFixed(2)}`
        );
      }
    }
  }
});

test("Two snapped clusters combining preserve both sides with zero crossovers and low jump", () => {
  const pins = [];
  for (let i = 0; i < 12; i += 1) {
    const a = i * 2.399963229728653;
    const r = 0.03 + Math.sqrt(i / 12) * 0.14;
    pins.push({
      id: `west-${i}`,
      lat: 40.0 + Math.sin(a) * r * 0.72,
      lng: -74.6 + Math.cos(a) * r,
      icon: "✂️",
      __kind: "approved",
      __order: i,
      __key: `approved-west-${i}`,
    });
    pins.push({
      id: `east-${i}`,
      lat: 40.0 + Math.sin(a) * r * 0.72,
      lng: -73.4 + Math.cos(a) * r,
      icon: "💈",
      __kind: "approved",
      __order: 12 + i,
      __key: `approved-east-${i}`,
    });
  }

  // At z=6.2 West and East form 2 distinct clusters.
  const cSplit = buildDeterministicClusters(pins, 6.2, "mercator");
  assert.equal(cSplit.length, 2, `expected 2 split clusters at z=6.2, got ${cSplit.length}`);
  const lSplit = layoutClustersOnHexLattice(cSplit);

  // At z=4.0 they combine into 1 merged cluster.
  const zMerge = 4.0;
  const tier = getZoomTier(zMerge, "mercator");
  const hexSpacing = PIN_DIAMETER * tier.clusterPinScale + 3.5;
  const worldSize = 512 * Math.pow(2, zMerge);
  const cMerge = buildDeterministicClusters(pins, zMerge, "mercator");
  assert.equal(cMerge.length, 1, `expected 1 merged cluster at z=4.0, got ${cMerge.length}`);
  const lMerge = layoutClustersOnHexLattice(cMerge, {
    prevSlotMap: lSplit.slotMap,
    prevVisibleKeys: lSplit.visibleKeys,
  });

  let westKept = 0;
  let eastKept = 0;
  let totalJump = 0;
  let survivingCount = 0;

  const mergeAnchor = projectToWorldPx(
    cMerge[0].anchorLngLat[0],
    cMerge[0].anchorLngLat[1],
    worldSize
  );

  for (const node of lMerge.nodes) {
    if (node.isBadge) continue;
    const isWest = node.key.startsWith("approved-west-");
    if (isWest) westKept += 1;
    else eastKept += 1;

    const prev = lSplit.slotMap.get(node.key);
    if (prev) {
      const pp = projectToWorldPx(prev.anchorLngLat[0], prev.anchorLngLat[1], worldSize);
      const np = projectToWorldPx(node.anchorLngLat[0], node.anchorLngLat[1], worldSize);
      const jump = Math.hypot(
        np.wx + node.dx - (pp.wx + prev.dx),
        np.wy + node.dy - (pp.wy + prev.dy)
      );
      const prevRelX = pp.wx + prev.dx - mergeAnchor.wx;
      // No pin should flip far across the merged cluster from its previous side.
      assert.ok(
        Math.abs(node.dx - prevRelX) <= hexSpacing * 1.9,
        `pin ${node.key} jumped sideways from prevRelX=${prevRelX.toFixed(1)} to dx=${node.dx.toFixed(1)}`
      );
      totalJump += jump;
      survivingCount += 1;
    }
  }

  assert.ok(westKept >= 5, `expected >= 5 west pins retained, got ${westKept}`);
  assert.ok(eastKept >= 5, `expected >= 5 east pins retained, got ${eastKept}`);
  const avgJump = totalJump / Math.max(1, survivingCount);
  assert.ok(
    avgJump < hexSpacing * 1.8,
    `avg jump ${avgJump.toFixed(1)}px >= ${(hexSpacing * 1.8).toFixed(1)}px`
  );
});

test("PinSnapTracker glides absorbed cluster badge into combined cluster anchor", () => {
  const tracker = new PinSnapTracker();
  const project = ([lng, lat]) => ({ x: lng * 10, y: lat * 10 });

  const prevNodes = [
    {
      key: "cluster-badge-A",
      isBadge: true,
      clusterSeedKey: "pin-A",
      anchorLngLat: [10, 10],
      dx: 0,
      dy: 0,
      scale: 0.9,
    },
    {
      key: "cluster-badge-B",
      isBadge: true,
      clusterSeedKey: "pin-B",
      anchorLngLat: [20, 10], // 100px away (> BADGE_MATCH_MAX_DIST_PX=65)
      dx: 0,
      dy: 0,
      scale: 0.9,
    },
  ];
  const nextNodes = [
    {
      key: "cluster-badge-A",
      isBadge: true,
      clusterSeedKey: "pin-A",
      anchorLngLat: [12, 10],
      dx: 0,
      dy: 0,
      scale: 0.9,
    },
  ];
  const nextMembership = new Map([
    ["pin-A", [12, 10]],
    ["pin-B", [12, 10]],
  ]);

  const { exitingNodes } = tracker.reconcile(
    prevNodes,
    nextNodes,
    nextMembership,
    project,
    1000,
    { animate: true, reducedMotion: false, bounds: { width: 1000, height: 800 } }
  );

  assert.equal(exitingNodes.length, 1);
  assert.deepEqual(exitingNodes[0].anchorLngLat, [12, 10]);
  assert.equal(exitingNodes[0].dx, 0);
  assert.equal(exitingNodes[0].dy, 0);
  const sample = tracker.sample(exitingNodes[0].key, 0.9, 1000);
  assert.equal(sample.active, true);
  assert.equal(sample.dx, 80); // 200 (old B) - 120 (combined A)
});

test("Globe low-zoom clusters stay tightly spaced at US and EU latitudes with globeCenterLat", () => {
  const devDummyPath = path.resolve(__dirname, "../../public/dev-dummy-pins.json");
  const pins = fs.existsSync(devDummyPath)
    ? JSON.parse(fs.readFileSync(devDummyPath, "utf8")).map((p, i) => ({
        ...p,
        __kind: "approved",
        __order: i,
        __key: `approved-${p.id}`,
      }))
    : build700RealisticPins();

  const globeProject = (lng, lat, centerLng, centerLat, zoom) => {
    const worldSize = 512 * Math.pow(2, zoom);
    const cosCL = Math.cos((centerLat * Math.PI) / 180);
    const R = worldSize / (2 * Math.PI * cosCL);
    const v = lngLatToUnitVec(lng, lat);
    const c = lngLatToUnitVec(centerLng, centerLat);
    const ex = -Math.sin((centerLng * Math.PI) / 180);
    const ey = Math.cos((centerLng * Math.PI) / 180);
    const nx = -c.uz * ey;
    const ny = c.uz * ex;
    const nz = c.ux * ey - c.uy * ex;
    const camDist = 900 * 1.5;
    const dot = v.ux * c.ux + v.uy * c.uy + v.uz * c.uz;
    const persp = camDist / (camDist + (1 - dot) * R);
    return {
      x: (v.ux * ex + v.uy * ey) * R * persp,
      y: -(v.ux * nx + v.uy * ny + v.uz * nz) * R * persp,
      limbScale: Math.max(0.58, Math.min(1, dot * persp)),
      dot,
    };
  };

  const cases = [
    {
      label: "US",
      centerLng: -78,
      centerLat: 37,
      filter: ([lng, lat]) => lng > -105 && lng < -60 && lat > 22 && lat < 50,
    },
    {
      label: "EU",
      centerLng: 10,
      centerLat: 50,
      filter: ([lng, lat]) => lng > -10 && lng < 25 && lat > 36 && lat < 60,
    },
  ];

  for (const [zb, liveZ] of [
    [2.4, 2.4],
    [2.8, 2.8],
    [3.2, 3.2],
    [3.2, 3.55],
  ]) {
    const clusters = buildDeterministicClusters(pins, zb, "globe");
    for (const c of cases) {
      const { nodes } = layoutClustersOnHexLattice(clusters, {
        layoutZoom: liveZ,
        globeCenterLat: c.centerLat,
      });
      const projected = nodes
        .filter((n) => c.filter(n.anchorLngLat))
        .map((n) => {
          const p = globeProject(n.anchorLngLat[0], n.anchorLngLat[1], c.centerLng, c.centerLat, liveZ);
          return {
            n,
            dot: p.dot,
            x: p.x + n.dx * p.limbScale,
            y: p.y + n.dy * p.limbScale,
            r: (PIN_DIAMETER * n.scale * p.limbScale) / 2,
          };
        })
        .filter((p) => p.dot > 0.6);

      const multiSeeds = new Set(
        projected.filter((p) => p.n.clusterSize >= 4).map((p) => p.n.clusterSeedKey)
      );
      const minGaps = [];
      for (const seed of multiSeeds) {
        let best = Infinity;
        const mine = projected.filter((p) => p.n.clusterSeedKey === seed);
        const others = projected.filter(
          (p) => p.n.clusterSeedKey !== seed && multiSeeds.has(p.n.clusterSeedKey)
        );
        for (const a of mine) {
          for (const b of others) {
            const g = Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
            if (g < best) best = g;
          }
        }
        if (Number.isFinite(best)) minGaps.push(best);
      }
      minGaps.sort((a, b) => a - b);
      const medianGap = minGaps[Math.floor(minGaps.length / 2)];
      const maxGapAllowed = c.label === "EU" && liveZ > zb + 0.2 ? 18 : 7;
      assert.ok(
        medianGap <= maxGapAllowed,
        `${c.label} z=${zb}/${liveZ}: median inter-cluster gap ${medianGap.toFixed(1)}px > ${maxGapAllowed}px`
      );

      let worstOverlap = 0;
      for (let i = 0; i < projected.length; i += 1) {
        for (let j = i + 1; j < projected.length; j += 1) {
          if (projected[i].n.clusterSeedKey === projected[j].n.clusterSeedKey) continue;
          const g =
            Math.hypot(projected[i].x - projected[j].x, projected[i].y - projected[j].y) -
            projected[i].r -
            projected[j].r;
          if (g < worstOverlap) worstOverlap = g;
        }
      }
      assert.ok(
        worstOverlap >= -8,
        `${c.label} z=${zb}/${liveZ}: severe overlap ${worstOverlap.toFixed(1)}px < -8px`
      );
    }
  }
});

test("resolveClusterCityLabel handles single, suburb, dual-city, regional, and fallback clusters", () => {
  const makePin = (city, lat, lng, extra = {}) => ({
    city,
    lat,
    lng,
    __kind: "approved",
    ...extra,
  });

  // 1. Single city with casing/whitespace variants
  const single = resolveClusterCityLabel({
    denseLngLat: [-74.0, 40.71],
    pins: [
      makePin("New York", 40.71, -74.0),
      makePin(" new york ", 40.72, -73.99),
      makePin("New York", 40.73, -73.98),
    ],
  });
  assert.equal(single.title, "New York");
  assert.equal(single.subtitle, "3 pins");

  // 2. Strongly dominant city (>= 75%) ignores single distant outlier
  const dominant = resolveClusterCityLabel({
    denseLngLat: [13.4, 52.52],
    pins: [
      ...Array.from({ length: 19 }, () => makePin("Berlin", 52.52, 13.4)),
      makePin("Prague", 50.08, 14.43),
    ],
  });
  assert.equal(dominant.title, "Berlin");
  assert.equal(dominant.subtitle, "20 pins");

  // 3. Two distinct distant cities (>= 45km) with substantial secondary share
  const dualDistant = resolveClusterCityLabel({
    denseLngLat: [-77.04, 38.91],
    pins: [
      ...Array.from({ length: 20 }, () => makePin("Washington", 38.91, -77.04)),
      ...Array.from({ length: 10 }, () => makePin("Baltimore", 39.29, -76.61)),
    ],
  });
  assert.equal(dualDistant.title, "Washington & Baltimore");
  assert.equal(dualDistant.subtitle, "30 pins");

  // 4. Two nearby cities (< 45km, metro + suburb) collapse to "<City> area"
  const dualSuburb = resolveClusterCityLabel({
    denseLngLat: [-74.0, 40.71],
    pins: [
      ...Array.from({ length: 14 }, () => makePin("New York", 40.71, -74.0)),
      ...Array.from({ length: 8 }, () => makePin("Jersey City", 40.72, -74.05)),
    ],
  });
  assert.equal(dualSuburb.title, "New York area");

  // 5. Multi-city broad cluster (< 45% primary) shows top two & more when concise
  const regional = resolveClusterCityLabel({
    denseLngLat: [-0.12, 51.5],
    pins: [
      ...Array.from({ length: 16 }, () => makePin("London", 51.5, -0.12)),
      ...Array.from({ length: 12 }, () => makePin("Paris", 48.86, 2.35)),
      ...Array.from({ length: 6 }, () => makePin("Amsterdam", 52.37, 4.9)),
      ...Array.from({ length: 6 }, () => makePin("Brussels", 50.85, 4.35)),
    ],
  });
  assert.equal(regional.title, "London, Paris & more");
  assert.equal(regional.subtitle, "40 pins");

  // 6. Standard two-word multi-city names fit in "<City A>, <City B> & more"
  const sfLaRegional = resolveClusterCityLabel({
    denseLngLat: [-122.42, 37.77],
    pins: [
      ...Array.from({ length: 12 }, () => makePin("San Francisco", 37.77, -122.42)),
      ...Array.from({ length: 11 }, () => makePin("Los Angeles", 34.05, -118.24)),
      ...Array.from({ length: 6 }, () => makePin("San Diego", 32.72, -117.16)),
      ...Array.from({ length: 3 }, () => makePin("Phoenix", 33.45, -112.07)),
    ],
  });
  assert.equal(sfLaRegional.title, "San Francisco, Los Angeles & more");

  // 6b. Very long combined names fall back cleanly to "<City A> area" (never "+ N cities")
  const veryLongRegional = resolveClusterCityLabel({
    denseLngLat: [-79.97, 32.85],
    pins: [
      ...Array.from({ length: 6 }, () => makePin("North Charleston", 32.85, -79.97)),
      ...Array.from({ length: 5 }, () => makePin("Winston-Salem", 36.1, -80.24)),
      ...Array.from({ length: 5 }, () => makePin("Greenville", 34.85, -82.39)),
    ],
  });
  assert.equal(veryLongRegional.title, "North Charleston area");

  // 6c. Two dominant distant cities with tiny straggler still show "<City A> & <City B>"
  const twoPlusStraggler = resolveClusterCityLabel({
    denseLngLat: [-73.57, 45.5],
    pins: [
      ...Array.from({ length: 11 }, () => makePin("Montreal", 45.5, -73.57)),
      ...Array.from({ length: 5 }, () => makePin("Ottawa", 45.42, -75.7)),
      makePin("Burlington", 44.48, -73.21),
    ],
  });
  assert.equal(twoPlusStraggler.title, "Montreal & Ottawa");

  // 7. Tie-break by proximity to denseLngLat
  const tied = resolveClusterCityLabel({
    denseLngLat: [-95.37, 29.76],
    pins: [
      ...Array.from({ length: 5 }, () => makePin("Dallas", 32.78, -96.8)),
      ...Array.from({ length: 5 }, () => makePin("Houston", 29.76, -95.37)),
    ],
  });
  assert.equal(tied.title, "Houston & Dallas");

  // 8. Fallbacks when city is missing: state_province -> country -> Pending pins -> null
  const stateFallback = resolveClusterCityLabel({
    pins: [makePin("", 34.05, -118.24, { state_province: "CA", country: "US" })],
  });
  assert.equal(stateFallback.title, "CA");

  const countryFallback = resolveClusterCityLabel({
    pins: [makePin("", 48.86, 2.35, { country: "France" })],
  });
  assert.equal(countryFallback.title, "France");

  const pendingOnly = resolveClusterCityLabel({
    pins: [
      { lat: 40.71, lng: -74.0, __kind: "pending" },
      { lat: 40.72, lng: -74.01, __kind: "pending" },
    ],
  });
  assert.equal(pendingOnly.title, "Pending pins");
  assert.equal(pendingOnly.subtitle, "2 pins");

  const emptyMeta = resolveClusterCityLabel({
    pins: [
      { lat: 40.71, lng: -74.0, __kind: "approved" },
      { lat: 40.72, lng: -74.01, __kind: "approved" },
    ],
  });
  assert.equal(emptyMeta.title, null);
  assert.equal(emptyMeta.text, "2 pins");
});

test("badge nodes carry resolved cityTitle across dev-dummy-pins.json", () => {
  const devDummyPath = path.resolve(__dirname, "../../public/dev-dummy-pins.json");
  if (!fs.existsSync(devDummyPath)) return;
  const raw = JSON.parse(fs.readFileSync(devDummyPath, "utf8"));
  const pins = raw.map((p, i) => ({
    ...p,
    __kind: "approved",
    __order: i,
    __key: `approved-${p.id}`,
  }));

  for (const z of [3.2, 4.8]) {
    const clusters = buildDeterministicClusters(pins, z, "mercator");
    const { nodes } = layoutClustersOnHexLattice(clusters);
    const badges = nodes.filter((n) => n.isBadge);
    assert.ok(badges.length > 0, `expected badges at z=${z}`);
    for (const badge of badges) {
      assert.ok(
        typeof badge.cityTitle === "string" && badge.cityTitle.length > 0,
        `expected non-empty cityTitle on badge ${badge.key} at z=${z}`
      );
      assert.equal(badge.citySubtitle, `${badge.clusterSize} pins`);
    }
  }
});

test("createOffsetTransform and transformNodeOffset rotate offsets accurately for all bearings", () => {
  const cases = [
    { bearing: 0, dx: 10, dy: 0, ex: 10, ey: 0 },
    { bearing: 0, dx: 0, dy: 10, ex: 0, ey: 10 },
    { bearing: 90, dx: 10, dy: 0, ex: 0, ey: -10 },
    { bearing: 90, dx: 0, dy: 10, ex: 10, ey: 0 },
    { bearing: -90, dx: 10, dy: 0, ex: 0, ey: 10 },
    { bearing: -90, dx: 0, dy: 10, ex: -10, ey: 0 },
    { bearing: 180, dx: 10, dy: 0, ex: -10, ey: 0 },
    { bearing: 180, dx: 0, dy: 10, ex: 0, ey: -10 },
  ];

  for (const c of cases) {
    const tf = createOffsetTransform({ bearingDeg: c.bearing, isLowZoomGlobe: false });
    const out = transformNodeOffset(c.dx, c.dy, [0, 0], tf, 1);
    assert.ok(
      Math.abs(out.dx - c.ex) < 1e-6 && Math.abs(out.dy - c.ey) < 1e-6,
      `bearing=${c.bearing} (${c.dx},${c.dy}) expected (${c.ex},${c.ey}), got (${out.dx.toFixed(4)},${out.dy.toFixed(4)})`
    );
  }

  // Globe center point must agree identically with Mercator bearing rotation.
  for (const bearing of [0, 45, 90, -75, 180]) {
    const mercTf = createOffsetTransform({ bearingDeg: bearing, isLowZoomGlobe: false });
    const globeTf = createOffsetTransform({
      bearingDeg: bearing,
      isLowZoomGlobe: true,
      centerLng: -78,
      centerLat: 37,
    });
    const mOut = transformNodeOffset(14, -9, [-78, 37], mercTf, 1);
    const gOut = transformNodeOffset(14, -9, [-78, 37], globeTf, 1);
    assert.ok(
      Math.abs(mOut.dx - gOut.dx) < 1e-6 && Math.abs(mOut.dy - gOut.dy) < 1e-6,
      `globe center mismatch at bearing=${bearing}`
    );
  }

  assert.equal(shortestBearingDelta(355, 5), 10);
  assert.equal(shortestBearingDelta(-170, 170), 20);
  assert.equal(shortestBearingDelta(90, -90), 180);
});

test("700-pin Mercator preserves overlap-free hex grid identically at any map bearing", () => {
  const pins = build700RealisticPins();
  const bearings = [0, 17, 30, 60, 80, 90, 135, 180, -45, -90];

  for (const z of [2.4, 3.2, 4.4, 5.6, 8.0]) {
    const clusters = buildDeterministicClusters(pins, z, "mercator");
    const { nodes } = layoutClustersOnHexLattice(clusters, { layoutZoom: z });
    const worldSize = 512 * Math.pow(2, z);

    const projectAll = (bearingDeg) => {
      const rad = (bearingDeg * Math.PI) / 180;
      const cosB = Math.cos(rad);
      const sinB = Math.sin(rad);
      const tf = createOffsetTransform({ bearingDeg, isLowZoomGlobe: false });
      return nodes.map((node) => {
        const p = projectToWorldPx(node.anchorLngLat[0], node.anchorLngLat[1], worldSize);
        const ax = p.wx * cosB + p.wy * sinB;
        const ay = -p.wx * sinB + p.wy * cosB;
        const off = transformNodeOffset(node.dx, node.dy, node.anchorLngLat, tf, 1);
        return {
          node,
          x: ax + off.dx,
          y: ay + off.dy,
          r: (PIN_DIAMETER * node.scale) / 2,
        };
      });
    };

    const basePositions = projectAll(0);
    for (const bearing of bearings) {
      const rotPositions = projectAll(bearing);
      let worstGap = Infinity;
      for (let i = 0; i < rotPositions.length; i += 1) {
        const a = rotPositions[i];
        const a0 = basePositions[i];
        for (let j = i + 1; j < rotPositions.length; j += 1) {
          const b = rotPositions[j];
          const b0 = basePositions[j];
          const dRot = Math.hypot(a.x - b.x, a.y - b.y);
          const d0 = Math.hypot(a0.x - b0.x, a0.y - b0.y);
          assert.ok(
            Math.abs(dRot - d0) < 1e-6,
            `z=${z} bearing=${bearing}: pairwise distance drifted (${dRot} vs ${d0})`
          );
          const gap = dRot - a.r - b.r;
          if (gap < worstGap) worstGap = gap;
        }
      }
      assert.ok(
        worstGap >= 0,
        `z=${z} bearing=${bearing}: pin overlap detected (worstGap=${worstGap.toFixed(2)}px)`
      );
    }
  }
});

test("700-pin Globe low-zoom preserves overlap-free hex grid at any map bearing", () => {
  const devDummyPath = path.resolve(__dirname, "../../public/dev-dummy-pins.json");
  const pins = fs.existsSync(devDummyPath)
    ? JSON.parse(fs.readFileSync(devDummyPath, "utf8")).map((p, i) => ({
        ...p,
        __kind: "approved",
        __order: i,
        __key: `approved-${p.id}`,
      }))
    : build700RealisticPins();

  const globeProjectRotated = (lng, lat, centerLng, centerLat, zoom, bearingDeg) => {
    const worldSize = 512 * Math.pow(2, zoom);
    const cosCL = Math.max(0.35, Math.cos((centerLat * Math.PI) / 180));
    const R = worldSize / (2 * Math.PI * cosCL);
    const v = lngLatToUnitVec(lng, lat);
    const c = lngLatToUnitVec(centerLng, centerLat);
    const tf = createOffsetTransform({
      bearingDeg,
      isLowZoomGlobe: true,
      centerLng,
      centerLat,
    });
    const [rx, ry, rz] = tf.screenRight;
    const [dx, dy, dz] = tf.screenDown;
    const camDist = 900 * 1.5;
    const dot = v.ux * c.ux + v.uy * c.uy + v.uz * c.uz;
    const persp = camDist / (camDist + (1 - dot) * R);
    return {
      x: (v.ux * rx + v.uy * ry + v.uz * rz) * R * persp,
      y: (v.ux * dx + v.uy * dy + v.uz * dz) * R * persp,
      limbScale: Math.max(0.58, Math.min(1, dot * persp)),
      dot,
      tf,
    };
  };

  const cases = [
    {
      label: "US",
      centerLng: -78,
      centerLat: 37,
      filter: ([lng, lat]) => lng > -105 && lng < -60 && lat > 22 && lat < 50,
    },
    {
      label: "EU",
      centerLng: 10,
      centerLat: 50,
      filter: ([lng, lat]) => lng > -10 && lng < 25 && lat > 36 && lat < 60,
    },
  ];

  for (const z of [2.4, 3.2]) {
    const clusters = buildDeterministicClusters(pins, z, "globe");
    for (const c of cases) {
      const { nodes } = layoutClustersOnHexLattice(clusters, {
        layoutZoom: z,
        globeCenterLat: c.centerLat,
      });

      let refWorstGap = null;
      for (const bearing of [0, 45, 80, 90, 180, -75]) {
        const projected = nodes
          .filter((n) => c.filter(n.anchorLngLat))
          .map((n) => {
            const p = globeProjectRotated(
              n.anchorLngLat[0],
              n.anchorLngLat[1],
              c.centerLng,
              c.centerLat,
              z,
              bearing
            );
            const off = transformNodeOffset(n.dx, n.dy, n.anchorLngLat, p.tf, p.limbScale);
            return {
              dot: p.dot,
              x: p.x + off.dx,
              y: p.y + off.dy,
              r: (PIN_DIAMETER * n.scale * p.limbScale) / 2,
            };
          })
          .filter((p) => p.dot > 0.6);

        let worstGap = Infinity;
        for (let i = 0; i < projected.length; i += 1) {
          for (let j = i + 1; j < projected.length; j += 1) {
            const g =
              Math.hypot(projected[i].x - projected[j].x, projected[i].y - projected[j].y) -
              projected[i].r -
              projected[j].r;
            if (g < worstGap) worstGap = g;
          }
        }
        assert.ok(
          worstGap >= 2.0,
          `Globe ${c.label} z=${z} bearing=${bearing}: expected positive gap >= 2.0px, got ${worstGap.toFixed(2)}px`
        );
        if (refWorstGap === null) {
          refWorstGap = worstGap;
        } else {
          assert.ok(
            Math.abs(worstGap - refWorstGap) < 1e-6,
            `Globe ${c.label} z=${z} bearing=${bearing}: gap not bearing-invariant (${worstGap} vs ${refWorstGap})`
          );
        }
      }
    }
  }
});

test("PinSnapTracker reconciles rotated offsets accurately at 90deg bearing", () => {
  const tracker = new PinSnapTracker();
  const tf = createOffsetTransform({ bearingDeg: 90, isLowZoomGlobe: false });
  // Map rotated +90deg: East (+lng) points UP (-y), South (+lat-down) points RIGHT (+x).
  const projectRotated = ([lng, lat]) => ({ x: -lat * 10, y: -lng * 10 });
  const transformOffset = (node) =>
    transformNodeOffset(node.dx, node.dy, node.anchorLngLat, tf, 1);

  const prevNodes = [
    { key: "stay", isBadge: false, anchorLngLat: [10, 20], dx: 20, dy: 0, scale: 1 },
    { key: "shift", isBadge: false, anchorLngLat: [10, 20], dx: 20, dy: 0, scale: 1 },
  ];
  const nextNodes = [
    { key: "stay", isBadge: false, anchorLngLat: [10, 20], dx: 20, dy: 0, scale: 1 },
    { key: "shift", isBadge: false, anchorLngLat: [10, 20], dx: 0, dy: 20, scale: 1 },
  ];

  tracker.reconcile(
    prevNodes,
    nextNodes,
    new Map([
      ["stay", [10, 20]],
      ["shift", [10, 20]],
    ]),
    projectRotated,
    1000,
    { animate: true, reducedMotion: false, bounds: { width: 1000, height: 800 }, transformOffset }
  );

  // Unchanged rotated pin must stay stationary with zero snap track.
  const stay = tracker.sample("stay", 1, 1000);
  assert.equal(stay.active, false);
  assert.equal(stay.dx, 0);
  assert.equal(stay.dy, 0);

  // Shifted pin: prev screen offset (0, -20), next screen offset (+20, 0) -> snap delta (-20, -20).
  const shift = tracker.sample("shift", 1, 1000);
  assert.equal(shift.active, true);
  assert.ok(Math.abs(shift.dx - -20) < 1e-6, `expected dx=-20, got ${shift.dx}`);
  assert.ok(Math.abs(shift.dy - -20) < 1e-6, `expected dy=-20, got ${shift.dy}`);
});
