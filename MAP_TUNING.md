# Map tuning

Adjust the clustering, layout, and animation feel in `src/mapConstants.js`:

- `PIN_DIAMETER`, `CLUSTER_COLLISION_PADDING`: screen-space hit size for collision-based clustering.
- `HONEYCOMB_MAX`: maximum number of pins rendered in honeycomb clusters before collapsing overflow behind a `➕` node.
- `ANIMATION_TIMING`: ms for enter/exit/move/label fades.
- `LABEL_*` values: padding, gap, and max label width for decluttering. To pull labels closer, lower `LABEL_HORIZONTAL_GAP` / `LABEL_VERTICAL_GAP` and `LABEL_MARGIN` (but keep enough to avoid icon overlap).
- Honeycomb placement is “sticky”: pins try to re-use their previous hex slot and new pins fill the nearest free slot. Extra offset capacity helps new pins attach on the correct side without shuffling existing pins.

Interaction zoom targets live in `src/components/MapView.jsx` (`MAP_CLICK_TARGET_ZOOM`, `CITY_OVERVIEW_ZOOM`) if deeper zoom-on-click is desired.
