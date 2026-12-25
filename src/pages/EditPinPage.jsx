import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import MapView from "../components/MapView";
import Panel from "../components/Panel";
import EditPinPanel from "../components/EditPinPanel";
import TitleCard from "../components/TitleCard";
import LocationSearchBar from "../components/LocationSearchBar";
import ZoomControls from "../components/ZoomControls";
import ConfigErrorNotice from "../components/ConfigErrorNotice";
import { supabaseConfigError } from "../supabaseClient";
import { useBubbleOptions, useMapControls, useViewport } from "../hooks";
import usePinEditForm from "../hooks/usePinEditForm";

export default function EditPinPage({ hasTurnstileSession = false }) {
  const [params] = useSearchParams();
  const [pinId] = useState(() => params.get("id"));
  const [token] = useState(() => params.get("token"));
  const navigate = useNavigate();

  useViewport();

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (params.get("token") || params.get("id")) {
      window.history.replaceState({}, "", "/edit-pin");
    }
  }, [params]);

  const { bubbleOptions, customInterestOptions, handleCustomOption } = useBubbleOptions({
    enabled: hasTurnstileSession,
  });
  const interestPopularity = useMemo(() => new Map(), []);

  const editForm = usePinEditForm({
    pinId,
    token,
    bubbleOptions,
    customInterestOptions,
    interestPopularity,
  });

  const [panelPlacement, setPanelPlacement] = useState("side");
  const [activePanel] = useState("edit");
  const [projectionMode, setProjectionMode] = useState("mercator");
  const [mapErrorMessage, setMapErrorMessage] = useState(null);
  const [pickingLocation, setPickingLocation] = useState(false);
  const [crosshairLocation, setCrosshairLocation] = useState(null);
  const titleCardRef = useRef(null);
  const pinPanelRef = useRef(null);
  const [titleCardBounds, setTitleCardBounds] = useState({ top: 0, bottom: 0, height: 0 });
  const [pinPanelBounds, setPinPanelBounds] = useState(null);

  const {
    handleMapReady,
    handleZoomIn,
    handleZoomOut,
    canZoomIn,
    canZoomOut,
    handleLocateMe,
    locating,
    locateError,
    handleSelectPlace,
    applyProjection,
  } = useMapControls({
    projectionMode,
    isAddMode: true,
  });

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mediaQuery = window.matchMedia("(min-width: 960px), (orientation: landscape) and (min-width: 560px)");
    const updatePlacement = (matches) => {
      setPanelPlacement(matches ? "side" : "bottom");
    };
    updatePlacement(mediaQuery.matches);
    const handleChange = (event) => updatePlacement(event.matches);
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  const pendingIcon = editForm.form.icon || "🧭";
  const isMobileCrosshairEdit = panelPlacement === "bottom" && pickingLocation;

  const confirmExit = () => {
    const shouldPrompt =
      !editForm.hasCompleted && !editForm.fatalError && !editForm.error && !editForm.submitting;
    if (shouldPrompt && !window.confirm("Discard changes and return to the map?")) {
      return;
    }
    navigate("/");
  };

  useEffect(() => {
    const updateTitleBounds = () => {
      const node = titleCardRef.current;
      if (!node) {
        setTitleCardBounds({ top: 0, bottom: 0, height: 0 });
        return;
      }
      const rect = node.getBoundingClientRect();
      setTitleCardBounds({ top: rect.top, bottom: rect.bottom, height: rect.height });
    };
    updateTitleBounds();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateTitleBounds) : null;
    if (ro && titleCardRef.current) ro.observe(titleCardRef.current);
    window.addEventListener("resize", updateTitleBounds);
    return () => {
      window.removeEventListener("resize", updateTitleBounds);
      ro?.disconnect();
    };
  }, []);

  useEffect(() => {
    const updatePanelBounds = () => {
      const node = pinPanelRef.current;
      if (!node) {
        setPinPanelBounds(null);
        return;
      }
      const rect = node.getBoundingClientRect();
      setPinPanelBounds({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height });
    };
    updatePanelBounds();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePanelBounds) : null;
    if (ro && pinPanelRef.current) ro.observe(pinPanelRef.current);
    window.addEventListener("resize", updatePanelBounds);
    return () => {
      window.removeEventListener("resize", updatePanelBounds);
      ro?.disconnect();
    };
  }, [panelPlacement, pickingLocation]);

  if (supabaseConfigError) {
    return <ConfigErrorNotice message={supabaseConfigError.message} />;
  }

  const toggleProjection = () => {
    setProjectionMode((prev) => {
      const next = prev === "mercator" ? "globe" : "mercator";
      applyProjection(next);
      return next;
    });
  };

  const currentViewportHeight =
    typeof window !== "undefined" ? window.visualViewport?.height || window.innerHeight || 800 : 800;
  const hideZoomControls =
    panelPlacement === "bottom" &&
    Boolean(pinPanelBounds && pinPanelBounds.height > currentViewportHeight * 0.68);
  const zoomControlsStyle =
    panelPlacement === "bottom" && pinPanelBounds && !hideZoomControls
      ? {
          bottom: `calc(${Math.max(0, Math.round(currentViewportHeight - pinPanelBounds.top))}px + 12px)`,
        }
      : undefined;

  return (
    <div className="app-shell">
      <MapView
        pins={editForm.initialPin && !editForm.locationDirty ? [editForm.initialPin] : []}
        pendingPins={[]}
        pendingLocation={
          !isMobileCrosshairEdit && editForm.locationDirty ? editForm.selectedLocation : null
        }
        pendingIcon={pendingIcon}
        enableAddMode
        crosshairMode={isMobileCrosshairEdit}
        crosshairIcon={pendingIcon}
        onCrosshairLocationChange={setCrosshairLocation}
        crosshairRadiusLocation={isMobileCrosshairEdit ? crosshairLocation : null}
        panelPlacement={panelPlacement}
        projection={projectionMode}
        titleCardBounds={titleCardBounds}
        pinPanelBounds={pinPanelBounds}
        onMapReady={handleMapReady}
        onMapClick={(lngLat) => {
          if (!lngLat) return;
          editForm.setLocationFromMap(lngLat.lat, lngLat.lng);
        }}
        onMapError={(msg) => setMapErrorMessage(msg || null)}
      />

      <ZoomControls
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        canZoomIn={canZoomIn}
        canZoomOut={canZoomOut}
        onLocateMe={handleLocateMe}
        locating={locating}
        style={zoomControlsStyle}
        hidden={hideZoomControls}
      />

      <div className="overlay-rail">
        <TitleCard
          activePanel={null}
          onTogglePanel={confirmExit}
          projectionMode={projectionMode}
          onToggleProjection={toggleProjection}
          ref={titleCardRef}
        />
        {panelPlacement === "side" && (
          <Panel
            activePanel={activePanel}
            placement={panelPlacement}
            showFullAddForm
            titleCardHeight={titleCardBounds.height}
            onClose={confirmExit}
            ref={pinPanelRef}
          >
            <EditPinPanel
              bubbleOptions={bubbleOptions}
              onAddInterest={(option) => handleCustomOption("interest_tags", option)}
              panelPlacement={panelPlacement}
              onSelectPlace={handleSelectPlace}
              {...editForm}
            />
          </Panel>
        )}
        {(mapErrorMessage || locateError) && (
          <div className="status error" style={{ margin: "0.75rem" }}>
            {mapErrorMessage || locateError}
          </div>
        )}
      </div>

      {panelPlacement === "bottom" && pickingLocation && (
        <Panel
          activePanel={activePanel}
          placement={panelPlacement}
          showFullAddForm={false}
          titleCardHeight={titleCardBounds.height}
          onClose={() => setPickingLocation(false)}
          ref={pinPanelRef}
        >
          <div className="panel-body">
            <div className="panel-section">
              <LocationSearchBar
                inlineResults
                onSelectPlace={handleSelectPlace}
                placeholder="Search city or place..."
              />
              <p className="panel-copy">
                Move the map to reposition your pin. We randomize new spots within ~1,500 ft for
                privacy.
              </p>
              <div className="location-chip-row">
                <span className="location-chip">
                  {crosshairLocation
                    ? `${crosshairLocation.lat.toFixed(4)}, ${crosshairLocation.lng.toFixed(4)}`
                    : "Centering…"}
                </span>
              </div>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="ghost"
                  style={{ flex: 1 }}
                  onClick={() => setPickingLocation(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="primary"
                  style={{ flex: 1 }}
                  disabled={!crosshairLocation}
                  onClick={() => {
                    if (crosshairLocation) {
                      editForm.setLocationFromMap(crosshairLocation.lat, crosshairLocation.lng);
                    }
                    setPickingLocation(false);
                  }}
                >
                  Use this spot
                </button>
              </div>
            </div>
          </div>
        </Panel>
      )}

      {panelPlacement === "bottom" && !pickingLocation && (
        <Panel
          activePanel={activePanel}
          placement={panelPlacement}
          showFullAddForm
          titleCardHeight={titleCardBounds.height}
          titleCardBottom={titleCardBounds.bottom}
          draggable
          defaultSnap="half"
          allowSwipeDismiss={false}
          onClose={confirmExit}
          ref={pinPanelRef}
        >
          <EditPinPanel
            bubbleOptions={bubbleOptions}
            onAddInterest={(option) => handleCustomOption("interest_tags", option)}
            panelPlacement={panelPlacement}
            onStartPickLocation={() => setPickingLocation(true)}
            {...editForm}
          />
        </Panel>
      )}
    </div>
  );
}
