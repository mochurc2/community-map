import { Minus, Plus } from "lucide-react";

/**
 * ZoomControls Component
 *
 * Floating zoom in / zoom out buttons rendered in the lower-right corner
 * of the map on larger non-touch desktop/laptop screens.
 */
export function ZoomControls({
  onZoomIn = () => {},
  onZoomOut = () => {},
  canZoomIn = true,
  canZoomOut = true,
}) {
  const iconProps = { size: 18, strokeWidth: 1.8 };

  return (
    <div className="zoom-controls" role="group" aria-label="Map zoom controls">
      <button
        type="button"
        className="icon-pill icon-only zoom-control-button"
        aria-label="Zoom in"
        title="Zoom in"
        onClick={onZoomIn}
        disabled={!canZoomIn}
      >
        <Plus {...iconProps} />
      </button>
      <button
        type="button"
        className="icon-pill icon-only zoom-control-button"
        aria-label="Zoom out"
        title="Zoom out"
        onClick={onZoomOut}
        disabled={!canZoomOut}
      >
        <Minus {...iconProps} />
      </button>
    </div>
  );
}

export default ZoomControls;
