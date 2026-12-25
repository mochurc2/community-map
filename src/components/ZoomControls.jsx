import { LocateFixed, Minus, Plus } from "lucide-react";

/**
 * ZoomControls Component
 *
 * Floating Locate Me and zoom in / zoom out buttons rendered in the corner
 * of the map across desktop and mobile screens.
 */
export function ZoomControls({
  onZoomIn = () => {},
  onZoomOut = () => {},
  canZoomIn = true,
  canZoomOut = true,
  onLocateMe = null,
  locating = false,
  style = undefined,
  hidden = false,
}) {
  const iconProps = { size: 18, strokeWidth: 1.8 };

  return (
    <div
      className={`zoom-controls ${hidden ? "is-hidden" : ""}`}
      style={style}
      role="group"
      aria-label="Map zoom and location controls"
    >
      {onLocateMe && (
        <>
          <button
            type="button"
            className="icon-pill icon-only zoom-control-button"
            aria-label="Center map on my location"
            title="Locate me"
            onClick={onLocateMe}
            disabled={locating}
          >
            <LocateFixed
              {...iconProps}
              className={locating ? "is-spinning" : ""}
            />
          </button>
          <div className="zoom-controls-divider" aria-hidden="true" />
        </>
      )}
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
