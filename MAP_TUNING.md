# Map tuning

Adjust the clustering, layout, and animation feel in `src/mapConstants.js`:

- `PIN_DIAMETER`, `CLUSTER_COLLISION_PADDING`: base pin size and spacing.
- `CLUSTER_ZOOM_STEP`, `CLUSTER_ZOOM_HYSTERESIS`: quantized zoom bucket step and hysteresis band that keep clustering pan-invariant and prevent flickering across zoom thresholds.
- `CLUSTER_ZOOM_TIERS`: per-zoom-band configuration controlling:
  - `maxZoom`: exclusive upper zoom bound for the tier.
  - `radiusPx`: bounded clustering radius in screen pixels (prevents single-linkage mega-cluster chaining).
  - `maxSlots`, `maxRing`: maximum honeycomb cells (including the center `+N` numeric badge when overflow exists).
  - `clusterPinScale`, `singlePinScale`: pin circle scale at each zoom level so zoomed-out clusters remain compact and geographically readable.
- `HONEYCOMB_MAX`: default upper bound for honeycomb cluster slots.
- `ANIMATION_TIMING`: ms for snappy `snap`, `enter`, `exit`, `move`, `filter`, and `label` animations. Snap offsets decay independently of live map projection so panning never lags.
- `LABEL_*` values: padding, gap, and max label width for decluttering.

## Architecture (`src/map/`)

- `src/map/clustering.js`: deterministic, pan-invariant bounded-radius clustering (density-seeded greedy + 1-pass Voronoi refinement) in Web Mercator or 3D unit-sphere coordinates (low-zoom globe).
- `src/map/honeycombLayout.js`: shared hexagonal lattice nesting so adjacent clusters interlock edge-to-edge along their Voronoi border instead of collapsing into mega-clusters, with center `+N` numeric badges and `O(M log M)` circular-shift slot assignment.
- `src/map/labelDeclutter.js`: cached text measurement and single-side-per-pin collision-free label placement.
- `src/map/pinAnimator.js`: decoupled `easeOutCubic` snap tracker (`project(anchor) + snapOffset(t)`) with emerging/collapsing ghost transitions.

Interaction zoom targets live in `src/components/MapView.jsx` (`MAP_CLICK_TARGET_ZOOM`, `CITY_OVERVIEW_ZOOM`).
