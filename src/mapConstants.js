export const PIN_DIAMETER = 28;
export const PIN_RADIUS = PIN_DIAMETER / 2;
export const CLUSTER_COLLISION_PADDING = 2;

export const CLUSTER_ZOOM_STEP = 0.40;
export const CLUSTER_ZOOM_HYSTERESIS = 0.04;

export const HONEYCOMB_MAX = 37;

export const CLUSTER_ZOOM_TIERS = [
  { maxZoom: 3.5, radiusPx: 31, maxSlots: 13, maxRing: 2, clusterPinScale: 0.84, singlePinScale: 0.94 },
  { maxZoom: 4.6, radiusPx: 33, maxSlots: 19, maxRing: 2, clusterPinScale: 0.88, singlePinScale: 0.96 },
  { maxZoom: 5.8, radiusPx: 33, maxSlots: 27, maxRing: 3, clusterPinScale: 0.93, singlePinScale: 1.0 },
  { maxZoom: 7.4, radiusPx: 32, maxSlots: 37, maxRing: 3, clusterPinScale: 0.97, singlePinScale: 1.0 },
  { maxZoom: 10.5, radiusPx: 32, maxSlots: 50, maxRing: 4, clusterPinScale: 1.0, singlePinScale: 1.0 },
  { maxZoom: Infinity, radiusPx: 31, maxSlots: 61, maxRing: 4, clusterPinScale: 1.0, singlePinScale: 1.0 },
];

export const GLOBE_CLUSTER_MAX_ZOOM = 3.6;
export const GLOBE_SPHERE_MAX_ZOOM = 5.6;

export const GLOBE_CLUSTER_ZOOM_TIERS = [
  { maxZoom: 2.8, radiusPx: 48, maxSlots: 13, maxRing: 2, clusterPinScale: 0.78, singlePinScale: 0.88 },
  { maxZoom: GLOBE_CLUSTER_MAX_ZOOM, radiusPx: 42, maxSlots: 19, maxRing: 2, clusterPinScale: 0.86, singlePinScale: 0.95 },
];

export const LABEL_MAX_WIDTH = 148;
export const LABEL_LINE_HEIGHT = 16;
export const LABEL_HORIZONTAL_GAP = 4;
export const LABEL_PADDING_X = 9;
export const LABEL_PADDING_Y = 5;
export const LABEL_MARGIN = 1;
export const LABEL_VERTICAL_GAP = 2;

export const ANIMATION_TIMING = {
  snap: 120,
  enter: 130,
  exit: 105,
  move: 120,
  filter: 160,
  label: 110,
};
