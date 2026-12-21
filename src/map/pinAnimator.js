import { ANIMATION_TIMING } from "../mapConstants.js";

const MAX_SPAWN_OFFSET_PX = 280;
const MAX_EXITING_GHOSTS = 80;
const BADGE_MATCH_MAX_DIST_PX = 65;

export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

const clampVector = (dx, dy, maxLen) => {
  const len = Math.hypot(dx, dy);
  if (len <= maxLen || len === 0) return { dx, dy };
  const scale = maxLen / len;
  return { dx: dx * scale, dy: dy * scale };
};

/**
 * Tracks snappy screen-space offset animations decoupled from geographic projection.
 * screenPos(t) = project(anchorLngLat) + nodeOffset + snapOffset(t)
 * so panning/zooming always stays locked 0ms to the basemap even mid-animation.
 */
export class PinSnapTracker {
  constructor() {
    this.livePositions = new Map();
    this.tracks = new Map();
    this.prevMembership = new Map();
    this.generation = 0;
  }

  recordLive(key, x, y, scale, opacity) {
    let entry = this.livePositions.get(key);
    if (entry) {
      entry.x = x;
      entry.y = y;
      entry.scale = scale;
      entry.opacity = opacity;
    } else {
      this.livePositions.set(key, { x, y, scale, opacity });
    }
  }

  clearTracks() {
    this.tracks.clear();
  }

  reconcile(
    prevNodes,
    nextNodes,
    nextMembership,
    projectFn,
    now,
    { animate = true, reducedMotion = false, bounds = null, transformOffset = null } = {}
  ) {
    this.generation += 1;
    const gen = this.generation;
    const safeMembership = nextMembership instanceof Map ? nextMembership : new Map();

    if (!animate || reducedMotion || typeof projectFn !== "function") {
      this.tracks.clear();
      this.prevMembership = safeMembership;
      return { exitingNodes: [] };
    }

    // Index previous nodes so we compute their pre-transition screen position under the
    // CURRENT camera projection (never leaking camera pan/zoom deltas into snap offsets).
    const prevNodeByKey = new Map();
    const nextKeySet = new Set();
    for (let i = 0; i < nextNodes.length; i += 1) {
      nextKeySet.add(nextNodes[i].key);
    }

    const resolveOffset = (node) =>
      typeof transformOffset === "function"
        ? transformOffset(node)
        : { dx: node.dx ?? 0, dy: node.dy ?? 0 };

    const disappearingBadges = [];
    for (let i = 0; i < (prevNodes?.length || 0); i += 1) {
      const pNode = prevNodes[i];
      if (!pNode) continue;
      prevNodeByKey.set(pNode.key, pNode);
      if (pNode.isBadge && !nextKeySet.has(pNode.key)) {
        const pt = projectFn(pNode.anchorLngLat);
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          const activeSnap = this.sample(pNode.key, pNode.scale ?? 1, now);
          const off = resolveOffset(pNode);
          disappearingBadges.push({
            node: pNode,
            x: pt.x + off.dx + activeSnap.dx,
            y: pt.y + off.dy + activeSnap.dy,
            scale: activeSnap.scale,
            opacity: activeSnap.opacity,
          });
        }
      }
    }
    const claimedOldBadgeKeys = new Set();

    for (let i = 0; i < nextNodes.length; i += 1) {
      const node = nextNodes[i];

      const anchor = projectFn(node.anchorLngLat);
      if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) continue;
      const nextOff = resolveOffset(node);
      const tx = anchor.x + nextOff.dx;
      const ty = anchor.y + nextOff.dy;
      const targetScale = node.scale ?? 1;

      const prevNode = prevNodeByKey.get(node.key);
      if (prevNode) {
        const activeSnap = this.sample(node.key, prevNode.scale ?? 1, now);
        const prevAnchorNow = projectFn(prevNode.anchorLngLat);
        if (!prevAnchorNow || !Number.isFinite(prevAnchorNow.x) || !Number.isFinite(prevAnchorNow.y)) {
          this.tracks.delete(node.key);
          continue;
        }
        const prevOff = resolveOffset(prevNode);
        const prevNowX = prevAnchorNow.x + prevOff.dx + activeSnap.dx;
        const prevNowY = prevAnchorNow.y + prevOff.dy + activeSnap.dy;
        const sdx = prevNowX - tx;
        const sdy = prevNowY - ty;

        if (Math.hypot(sdx, sdy) > 0.75 || Math.abs(activeSnap.scale - targetScale) > 0.02) {
          this.tracks.set(node.key, {
            startDx: sdx,
            startDy: sdy,
            startScale: activeSnap.scale,
            targetScale,
            startOpacity: activeSnap.opacity,
            targetOpacity: 1,
            startTime: now,
            duration: ANIMATION_TIMING.snap,
          });
        } else {
          this.tracks.delete(node.key);
        }
      } else if (!node.isBadge && this.prevMembership.has(node.key)) {
        const spawn = projectFn(this.prevMembership.get(node.key));
        if (spawn && Number.isFinite(spawn.x) && Number.isFinite(spawn.y)) {
          const clamped = clampVector(spawn.x - tx, spawn.y - ty, MAX_SPAWN_OFFSET_PX);
          this.tracks.set(node.key, {
            startDx: clamped.dx,
            startDy: clamped.dy,
            startScale: targetScale * 0.45,
            targetScale,
            startOpacity: 0.15,
            targetOpacity: 1,
            startTime: now,
            duration: ANIMATION_TIMING.enter,
          });
        }
      } else if (node.isBadge) {
        // Match a disappearing badge within 65px so seed-pin changes glide smoothly instead of blinking.
        let bestOld = null;
        let bestDist = BADGE_MATCH_MAX_DIST_PX;
        for (let b = 0; b < disappearingBadges.length; b += 1) {
          const cand = disappearingBadges[b];
          if (claimedOldBadgeKeys.has(cand.node.key)) continue;
          const dist = Math.hypot(cand.x - tx, cand.y - ty);
          if (dist <= bestDist) {
            bestDist = dist;
            bestOld = cand;
          }
        }
        if (bestOld) {
          claimedOldBadgeKeys.add(bestOld.node.key);
          this.tracks.set(node.key, {
            startDx: bestOld.x - tx,
            startDy: bestOld.y - ty,
            startScale: bestOld.scale,
            targetScale,
            startOpacity: bestOld.opacity,
            targetOpacity: 1,
            startTime: now,
            duration: ANIMATION_TIMING.snap,
          });
        } else {
          this.tracks.set(node.key, {
            startDx: 0,
            startDy: 0,
            startScale: targetScale * 0.78,
            targetScale,
            startOpacity: 0.4,
            targetOpacity: 1,
            startTime: now,
            duration: ANIMATION_TIMING.snap,
          });
        }
      } else {
        this.tracks.set(node.key, {
          startDx: 0,
          startDy: 0,
          startScale: targetScale * 0.65,
          targetScale,
          startOpacity: 0,
          targetOpacity: 1,
          startTime: now,
          duration: ANIMATION_TIMING.enter,
        });
      }
    }

    const exitingNodes = [];
    const pad = 80;
    const minX = -pad;
    const minY = -pad;
    const maxX = bounds ? bounds.width + pad : Infinity;
    const maxY = bounds ? bounds.height + pad : Infinity;

    for (let i = 0; i < (prevNodes?.length || 0); i += 1) {
      if (exitingNodes.length >= MAX_EXITING_GHOSTS) break;
      const prevNode = prevNodes[i];
      if (!prevNode || nextKeySet.has(prevNode.key)) continue;

      if (claimedOldBadgeKeys.has(prevNode.key)) {
        this.tracks.delete(prevNode.key);
        this.livePositions.delete(prevNode.key);
        continue;
      }

      const prevAnchorNow = projectFn(prevNode.anchorLngLat);
      if (!prevAnchorNow || !Number.isFinite(prevAnchorNow.x) || !Number.isFinite(prevAnchorNow.y)) {
        this.tracks.delete(prevNode.key);
        this.livePositions.delete(prevNode.key);
        continue;
      }

      const activeSnap = this.sample(prevNode.key, prevNode.scale ?? 1, now);
      const prevLive = this.livePositions.get(prevNode.key);
      const startOpacity = prevLive ? prevLive.opacity : activeSnap.opacity;
      if (startOpacity <= 0.05) {
        this.tracks.delete(prevNode.key);
        this.livePositions.delete(prevNode.key);
        continue;
      }

      const prevOff = resolveOffset(prevNode);
      const prevNowX = prevAnchorNow.x + prevOff.dx + activeSnap.dx;
      const prevNowY = prevAnchorNow.y + prevOff.dy + activeSnap.dy;
      if (prevNowX < minX || prevNowX > maxX || prevNowY < minY || prevNowY > maxY) {
        this.tracks.delete(prevNode.key);
        this.livePositions.delete(prevNode.key);
        continue;
      }

      const exitKey = `exit-${gen}-${prevNode.key}`;
      const mergeDestAnchor =
        !prevNode.isBadge && safeMembership.has(prevNode.key)
          ? safeMembership.get(prevNode.key)
          : prevNode.isBadge &&
              prevNode.clusterSeedKey &&
              safeMembership.has(prevNode.clusterSeedKey)
            ? safeMembership.get(prevNode.clusterSeedKey)
            : null;
      if (mergeDestAnchor) {
        const dest = projectFn(mergeDestAnchor);
        if (!dest || !Number.isFinite(dest.x) || !Number.isFinite(dest.y)) {
          this.tracks.delete(prevNode.key);
          this.livePositions.delete(prevNode.key);
          continue;
        }
        const clamped = clampVector(
          prevNowX - dest.x,
          prevNowY - dest.y,
          MAX_SPAWN_OFFSET_PX
        );
        exitingNodes.push({
          ...prevNode,
          key: exitKey,
          isExiting: true,
          anchorLngLat: mergeDestAnchor,
          dx: 0,
          dy: 0,
        });
        this.tracks.set(exitKey, {
          startDx: clamped.dx,
          startDy: clamped.dy,
          startScale: activeSnap.scale,
          targetScale: (prevNode.scale ?? 1) * 0.4,
          startOpacity,
          targetOpacity: 0,
          startTime: now,
          duration: ANIMATION_TIMING.exit,
        });
      } else {
        exitingNodes.push({
          ...prevNode,
          key: exitKey,
          isExiting: true,
        });
        this.tracks.set(exitKey, {
          startDx: activeSnap.dx,
          startDy: activeSnap.dy,
          startScale: activeSnap.scale,
          targetScale: (prevNode.scale ?? 1) * 0.55,
          startOpacity,
          targetOpacity: 0,
          startTime: now,
          duration: ANIMATION_TIMING.exit,
        });
      }
      this.tracks.delete(prevNode.key);
      this.livePositions.delete(prevNode.key);
    }

    this.prevMembership = safeMembership;
    return { exitingNodes };
  }

  sample(key, defaultScale, now) {
    const track = this.tracks.get(key);
    if (!track) {
      return { dx: 0, dy: 0, scale: defaultScale, opacity: 1, active: false };
    }

    const elapsed = now - track.startTime;
    const rawT = track.duration > 0 ? elapsed / track.duration : 1;
    if (rawT >= 1) {
      this.tracks.delete(key);
      return {
        dx: 0,
        dy: 0,
        scale: track.targetScale,
        opacity: track.targetOpacity,
        active: false,
      };
    }

    const t = Math.max(0, rawT);
    const e = easeOutCubic(t);
    const inv = 1 - e;

    return {
      dx: track.startDx * inv,
      dy: track.startDy * inv,
      scale: track.startScale + (track.targetScale - track.startScale) * e,
      opacity: track.startOpacity + (track.targetOpacity - track.startOpacity) * e,
      active: true,
    };
  }

  hasActiveTracks(now) {
    if (this.tracks.size === 0) return false;
    for (const [key, track] of this.tracks) {
      if (now - track.startTime < track.duration) {
        return true;
      }
      this.tracks.delete(key);
    }
    return false;
  }

  pruneExpiredExiting(exitingNodes, now) {
    if (!exitingNodes || exitingNodes.length === 0) return exitingNodes;
    let changed = false;
    const kept = [];
    for (let i = 0; i < exitingNodes.length; i += 1) {
      const node = exitingNodes[i];
      const track = this.tracks.get(node.key);
      if (track && now - track.startTime < track.duration) {
        kept.push(node);
      } else {
        this.tracks.delete(node.key);
        this.livePositions.delete(node.key);
        changed = true;
      }
    }
    return changed ? kept : exitingNodes;
  }
}
