import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import MapView from "../components/MapView";
import Panel from "../components/Panel";
import EditPinPanel from "../components/EditPinPanel";
import TitleCard from "../components/TitleCard";
import ConfigErrorNotice from "../components/ConfigErrorNotice";
import { supabaseConfigError } from "../supabaseClient";
import { useBubbleOptions, useViewport } from "../hooks";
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
  const titleCardRef = useRef(null);
  const pinPanelRef = useRef(null);
  const [titleCardBounds, setTitleCardBounds] = useState({ top: 0, bottom: 0, height: 0 });
  const [pinPanelBounds, setPinPanelBounds] = useState(null);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mediaQuery = window.matchMedia("(min-width: 960px), (orientation: landscape)");
    const updatePlacement = (matches) => {
      setPanelPlacement(matches ? "side" : "bottom");
    };
    updatePlacement(mediaQuery.matches);
    const handleChange = (event) => updatePlacement(event.matches);
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  const pendingIcon = editForm.form.icon || "🧭";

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
      setPinPanelBounds({ top: rect.top, bottom: rect.bottom, height: rect.height });
    };
    updatePanelBounds();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updatePanelBounds) : null;
    if (ro && pinPanelRef.current) ro.observe(pinPanelRef.current);
    window.addEventListener("resize", updatePanelBounds);
    return () => {
      window.removeEventListener("resize", updatePanelBounds);
      ro?.disconnect();
    };
  }, []);

  if (supabaseConfigError) {
    return <ConfigErrorNotice message={supabaseConfigError.message} />;
  }

  return (
    <div className="app-shell">
      <MapView
        pins={editForm.initialPin && !editForm.locationDirty ? [editForm.initialPin] : []}
        pendingPins={[]}
        pendingLocation={editForm.locationDirty ? editForm.selectedLocation : null}
        pendingIcon={pendingIcon}
        enableAddMode
        panelPlacement={panelPlacement}
        projection={projectionMode}
        titleCardBounds={titleCardBounds}
        pinPanelBounds={pinPanelBounds}
        onMapClick={(lngLat) => {
          if (!lngLat) return;
          editForm.setLocationFromMap(lngLat.lat, lngLat.lng);
        }}
        onMapError={(msg) => setMapErrorMessage(msg || null)}
      />

      <div className="overlay-rail">
        <TitleCard
          activePanel={null}
          onTogglePanel={confirmExit}
          projectionMode={projectionMode}
          onToggleProjection={() =>
            setProjectionMode((prev) => (prev === "mercator" ? "globe" : "mercator"))
          }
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
              {...editForm}
            />
          </Panel>
        )}
        {mapErrorMessage && (
          <div className="status error" style={{ margin: "0.75rem" }}>
            {mapErrorMessage}
          </div>
        )}
      </div>

      {panelPlacement === "bottom" && (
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
            {...editForm}
          />
        </Panel>
      )}
    </div>
  );
}
