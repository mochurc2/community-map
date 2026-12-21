import {
  PIN_RADIUS,
  LABEL_MAX_WIDTH,
  LABEL_LINE_HEIGHT,
  LABEL_HORIZONTAL_GAP,
  LABEL_PADDING_X,
  LABEL_PADDING_Y,
  LABEL_MARGIN,
} from "../mapConstants.js";

const LABEL_FONT_PRIMARY = '600 13px "Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
const LABEL_FONT_SECONDARY = '12px "Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
const MAX_MEASURE_CACHE_SIZE = 2000;
const GRID_CELL_SIZE = 80;

const labelMeasureCache = new Map();

const boxesOverlap = (a, b) =>
  !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);

const measureLabelCached = (ctx, text) => {
  const cacheKey = ctx ? `ctx:${text}` : `est:${text}`;
  const cached = labelMeasureCache.get(cacheKey);
  if (cached) return cached;

  const lines = text.split("\n");
  let maxWidth = 0;
  let height = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (ctx) {
      ctx.font = i === 0 ? LABEL_FONT_PRIMARY : LABEL_FONT_SECONDARY;
      maxWidth = Math.max(maxWidth, Math.min(ctx.measureText(line).width, LABEL_MAX_WIDTH));
    } else {
      maxWidth = Math.max(maxWidth, Math.min(line.length * 7.2, LABEL_MAX_WIDTH));
    }
    height += LABEL_LINE_HEIGHT;
  }

  const size = {
    width: Math.min(maxWidth + LABEL_PADDING_X * 2, LABEL_MAX_WIDTH + LABEL_PADDING_X * 2),
    height: height + LABEL_PADDING_Y * 2,
    lines,
  };

  if (labelMeasureCache.size >= MAX_MEASURE_CACHE_SIZE) {
    const oldestKey = labelMeasureCache.keys().next().value;
    if (oldestKey !== undefined) labelMeasureCache.delete(oldestKey);
  }
  labelMeasureCache.set(cacheKey, size);
  return size;
};

/**
 * Compute collision-free labels for single pins and 2-pin pairs.
 * Each pin claims at most one side (right preferred, left fallback) so the
 * unplaced side never leaves an invisible ghost box blocking neighboring labels.
 *
 * @param {Array} visibleNodes - Array of `{ node, x, y }` screen-positioned nodes
 * @param {{ width: number, height: number }} bounds
 * @param {CanvasRenderingContext2D|null} ctx
 */
export const computeDeclutteredLabels = (visibleNodes, bounds, ctx = null) => {
  if (!visibleNodes || visibleNodes.length === 0) return [];
  if (!bounds || bounds.width < 10 || bounds.height < 10) return [];

  const grid = new Map();
  const addToGrid = (box) => {
    const startX = Math.floor(box.minX / GRID_CELL_SIZE);
    const endX = Math.floor(box.maxX / GRID_CELL_SIZE);
    const startY = Math.floor(box.minY / GRID_CELL_SIZE);
    const endY = Math.floor(box.maxY / GRID_CELL_SIZE);
    for (let gx = startX; gx <= endX; gx += 1) {
      for (let gy = startY; gy <= endY; gy += 1) {
        const key = `${gx}:${gy}`;
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(box);
      }
    }
  };

  // Add all visible pin/badge circles as obstacles.
  for (let i = 0; i < visibleNodes.length; i += 1) {
    const entry = visibleNodes[i];
    const r = PIN_RADIUS * (entry.node.scale ?? 1) + 2;
    addToGrid({
      minX: entry.x - r,
      maxX: entry.x + r,
      minY: entry.y - r,
      maxY: entry.y + r,
      pinKey: entry.node.key,
    });
  }

  const candidates = [];
  for (let i = 0; i < visibleNodes.length; i += 1) {
    const entry = visibleNodes[i];
    const node = entry.node;
    if (node.isBadge || node.clusterSize > 2 || !node.labelText) continue;
    const basePriority =
      (node.isSelected ? -10000 : 0) +
      (node.clusterSize > 1 ? node.clusterSize * 10 : 0) +
      (node.sortOrder ?? 0);
    candidates.push({
      key: `label-${node.key}-right`,
      node,
      x: entry.x,
      y: entry.y,
      side: "right",
      priority: basePriority,
      pinKey: node.key,
    });
    candidates.push({
      key: `label-${node.key}-left`,
      node,
      x: entry.x,
      y: entry.y,
      side: "left",
      priority: basePriority + 1,
      pinKey: node.key,
    });
  }

  candidates.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return 0;
  });

  const placed = [];
  const placedPinKeys = new Set();

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    // Prevent placing both sides (or leaving phantom collision boxes) for the same pin.
    if (placedPinKeys.has(candidate.pinKey)) continue;

    const node = candidate.node;
    const { width, height, lines } = measureLabelCached(ctx, node.labelText);
    const scale = node.scale ?? 1;
    const centerOffset = PIN_RADIUS * scale * 0.85;
    const left =
      candidate.side === "left"
        ? candidate.x - centerOffset - LABEL_HORIZONTAL_GAP - width
        : candidate.x + centerOffset + LABEL_HORIZONTAL_GAP;
    const top = candidate.y - height / 2;

    const box = {
      minX: left - LABEL_MARGIN,
      maxX: left + width + LABEL_MARGIN,
      minY: top - LABEL_MARGIN,
      maxY: top + height + LABEL_MARGIN,
      pinKey: candidate.pinKey,
    };

    if (box.maxX < 0 || box.minX > bounds.width || box.maxY < 0 || box.minY > bounds.height) {
      continue;
    }

    const startX = Math.floor(box.minX / GRID_CELL_SIZE);
    const endX = Math.floor(box.maxX / GRID_CELL_SIZE);
    const startY = Math.floor(box.minY / GRID_CELL_SIZE);
    const endY = Math.floor(box.maxY / GRID_CELL_SIZE);

    let collides = false;
    for (let gx = startX; gx <= endX && !collides; gx += 1) {
      for (let gy = startY; gy <= endY && !collides; gy += 1) {
        const bucket = grid.get(`${gx}:${gy}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k += 1) {
          const other = bucket[k];
          if (other.pinKey !== candidate.pinKey && boxesOverlap(box, other)) {
            collides = true;
            break;
          }
        }
      }
    }

    if (collides) continue;

    addToGrid(box);
    placedPinKeys.add(candidate.pinKey);
    placed.push({
      key: `label-${candidate.pinKey}`,
      pinKey: candidate.pinKey,
      anchorLngLat: node.anchorLngLat,
      pinDx: node.dx ?? 0,
      pinDy: node.dy ?? 0,
      offsetX: left - candidate.x,
      offsetY: top - candidate.y,
      width,
      height,
      lines,
      category: node.category,
      side: candidate.side,
    });
  }

  return placed;
};
