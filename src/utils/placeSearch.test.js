import test from "node:test";
import assert from "node:assert/strict";

import {
  computePlaceCameraTarget,
  partitionPlaceResults,
  processPlaceCandidates,
} from "./placeSearch.js";

const makeCandidate = ({
  id,
  name,
  placeType = "city",
  placeTypeLabel = "City",
  tier = 2,
  city = "",
  county = "",
  state = "",
  country = "United States",
  countryCode = "US",
  lat = 0,
  lng = 0,
  boundingbox = null,
  osmType = "R",
  hasExtent = true,
  providerRank = 0,
  label = null,
  sublabel = null,
}) => ({
  id: id || `${name}-${state}-${placeType}-${providerRank}`,
  name,
  label: label ?? (placeType === "county" && !/county/i.test(name) ? `${name} County` : name),
  sublabel:
    sublabel ??
    (placeType === "country"
      ? ""
      : [state, country].filter((x) => x && x.toLowerCase() !== name.toLowerCase()).join(", ")),
  city,
  county,
  state,
  country,
  countryCode,
  lat,
  lng,
  boundingbox,
  osmType,
  osmKey: "place",
  osmValue: placeType,
  hasExtent,
  placeType,
  placeTypeLabel,
  tier,
  providerRank,
});

test("partial queries rank major cities/countries ahead of obscure exact-match villages", () => {
  const candidates = [
    makeCandidate({
      name: "Par",
      placeType: "village",
      placeTypeLabel: "Village",
      tier: 5,
      state: "West Azerbaijan",
      country: "Iran",
      countryCode: "IR",
      lat: 37.6,
      lng: 45.1,
      osmType: "N",
      hasExtent: false,
      providerRank: 0,
    }),
    makeCandidate({
      name: "Par",
      placeType: "village",
      placeTypeLabel: "Village",
      tier: 5,
      state: "England",
      country: "United Kingdom",
      countryCode: "GB",
      lat: 50.35,
      lng: -4.71,
      osmType: "N",
      hasExtent: false,
      providerRank: 1,
    }),
    makeCandidate({
      name: "Paris",
      placeType: "city",
      placeTypeLabel: "City",
      tier: 2,
      state: "Île-de-France",
      country: "France",
      countryCode: "FR",
      lat: 48.85,
      lng: 2.35,
      providerRank: 2,
    }),
    makeCandidate({
      name: "Paraguay",
      placeType: "country",
      placeTypeLabel: "Country",
      tier: 0,
      country: "Paraguay",
      countryCode: "PY",
      lat: -23.32,
      lng: -58.17,
      providerRank: 4,
    }),
  ];

  const results = processPlaceCandidates(candidates, "Par");
  assert.equal(results[0].label, "Paris");
  assert.equal(results[1].label, "Paraguay");
});

test("deduplicates overlapping city + county/district and node + relation repeats", () => {
  const candidates = [
    makeCandidate({
      name: "Los Angeles",
      placeType: "city",
      placeTypeLabel: "City",
      tier: 2,
      state: "California",
      lat: 34.05,
      lng: -118.24,
      providerRank: 0,
    }),
    makeCandidate({
      name: "Los Angeles",
      placeType: "county",
      placeTypeLabel: "County",
      tier: 4,
      state: "California",
      lat: 34.31,
      lng: -118.22,
      providerRank: 1,
    }),
    makeCandidate({
      name: "Los Angeles",
      placeType: "city",
      placeTypeLabel: "City",
      tier: 2,
      state: "California",
      lat: 34.051,
      lng: -118.242,
      osmType: "N",
      hasExtent: false,
      providerRank: 2,
    }),
  ];

  const results = processPlaceCandidates(candidates, "Los Angeles");
  assert.equal(results.length, 1);
  assert.equal(results[0].placeType, "city");
});

test("keeps distinct New York City and New York State separated", () => {
  const candidates = [
    makeCandidate({
      name: "New York",
      placeType: "city",
      placeTypeLabel: "City",
      tier: 2,
      state: "New York",
      lat: 40.71,
      lng: -74.01,
      providerRank: 0,
    }),
    makeCandidate({
      name: "New York",
      placeType: "state",
      placeTypeLabel: "State",
      tier: 1,
      state: "",
      lat: 43.16,
      lng: -75.84,
      providerRank: 1,
    }),
  ];

  const results = processPlaceCandidates(candidates, "New York");
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map((r) => r.placeType),
    ["city", "state"]
  );
});

test("filters out irrelevant fuzzy-noise candidates for non-place terms", () => {
  const candidates = [
    makeCandidate({
      name: "Grover",
      placeType: "town",
      placeTypeLabel: "Town",
      tier: 3,
      state: "Colorado",
      lat: 40.87,
      lng: -104.22,
      providerRank: 0,
    }),
    makeCandidate({
      name: "Walmara",
      placeType: "county",
      placeTypeLabel: "County",
      tier: 4,
      country: "Ethiopia",
      countryCode: "ET",
      lat: 9.0,
      lng: 38.5,
      providerRank: 0,
    }),
  ];

  assert.equal(processPlaceCandidates(candidates, "grocery").length, 0);
  assert.equal(processPlaceCandidates(candidates, "walmart").length, 0);
});

test("partitionPlaceResults collapses obscure namesakes behind expandable overflow for dominant exact match", () => {
  const places = [
    { id: "1", label: "Australia", placeType: "country", tier: 0, isExactMatch: true },
    { id: "2", label: "Australian Capital Territory", placeType: "state", tier: 1, isExactMatch: false },
    { id: "3", label: "Australia", sublabel: "Matanzas, Cuba", placeType: "village", tier: 5, isExactMatch: true },
    { id: "4", label: "Australia", sublabel: "Meta, Colombia", placeType: "village", tier: 5, isExactMatch: true },
  ];

  const { primary, overflow } = partitionPlaceResults(places, { compactLimit: 3 });
  assert.deepEqual(
    primary.map((p) => p.id),
    ["1", "2"]
  );
  assert.deepEqual(
    overflow.map((p) => p.id),
    ["3", "4"]
  );
});

test("computePlaceCameraTarget reliably frames Australia, antimeridian countries, and cities even with heavy padding", () => {
  // Australia has a 96-degree bbox stretching to Heard Island (-55.32, 72.25)
  const australia = {
    label: "Australia",
    placeType: "country",
    lat: -24.7761,
    lng: 134.755,
    boundingbox: [-55.3228, -9.088, 72.2462, 168.2261],
  };
  const ausCam = computePlaceCameraTarget(australia, {
    viewportWidth: 390,
    viewportHeight: 844,
    padding: { top: 80, bottom: 500, left: 16, right: 16 },
    minZoom: 2,
    maxZoom: 12.5,
  });
  assert.ok(ausCam);
  assert.ok(Math.abs(ausCam.center[0] - 134.755) < 0.01);
  assert.ok(Math.abs(ausCam.center[1] - -24.7761) < 0.01);
  assert.ok(ausCam.zoom >= 3.5 && ausCam.zoom <= 5.0);

  // France spans -178..172 due to Pacific territories
  const france = {
    label: "France",
    placeType: "country",
    lat: 46.6,
    lng: 1.89,
    boundingbox: [-50.22, 51.31, -178.39, 172.31],
  };
  const frCam = computePlaceCameraTarget(france, {
    viewportWidth: 1280,
    viewportHeight: 800,
    padding: { top: 18, bottom: 18, left: 420, right: 18 },
    minZoom: 2,
    maxZoom: 12.5,
  });
  assert.ok(Math.abs(frCam.center[0] - 1.89) < 0.01);
  assert.ok(Math.abs(frCam.center[1] - 46.6) < 0.01);

  // Normal city fits its clean bounding box
  const austin = {
    label: "Austin",
    placeType: "city",
    lat: 30.267,
    lng: -97.743,
    boundingbox: [30.1, 30.52, -97.94, -97.56],
  };
  const austinCam = computePlaceCameraTarget(austin, {
    viewportWidth: 1280,
    viewportHeight: 800,
    padding: { top: 18, bottom: 18, left: 420, right: 18 },
    minZoom: 2,
    maxZoom: 12.5,
  });
  assert.ok(Math.abs(austinCam.center[0] - -97.75) < 0.05);
  assert.ok(Math.abs(austinCam.center[1] - 30.31) < 0.05);
  assert.ok(austinCam.zoom >= 9 && austinCam.zoom <= 11.5);
});
