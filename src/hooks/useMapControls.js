import { useState, useRef, useCallback, useEffect } from "react";
import { computePlaceCameraTarget } from "../utils/placeSearch";

const clampLatLng = (lng, lat) => ({
  lng: Math.max(-178, Math.min(178, lng)),
  lat: Math.max(-60, Math.min(82, lat)),
});

/**
 * Shared map controller hook for projection, zoom buttons, on-demand geolocation,
 * and place search navigation.
 */
export function useMapControls({
  projectionMode = "mercator",
  isAddMode = false,
  getPadding = null,
} = {}) {
  const mapInstanceRef = useRef(null);
  const styleLoadHandlerRef = useRef(null);
  const zoomHandlerRef = useRef(null);
  const projectionModeRef = useRef(projectionMode);
  const getPaddingRef = useRef(getPadding);
  const isAddModeRef = useRef(isAddMode);
  const locateTimerRef = useRef(null);

  const [canZoomIn, setCanZoomIn] = useState(true);
  const [canZoomOut, setCanZoomOut] = useState(true);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState(null);
  const [gpsCoords, setGpsCoords] = useState(null);
  const [gpsPermission, setGpsPermission] = useState("unknown");

  useEffect(() => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      return undefined;
    }
    if (!navigator.permissions || typeof navigator.permissions.query !== "function") {
      return undefined;
    }

    let cancelled = false;
    let statusRef = null;
    navigator.permissions
      .query({ name: "geolocation" })
      .then((status) => {
        if (cancelled) return;
        statusRef = status;
        setGpsPermission(status.state);
        status.onchange = () => {
          if (!cancelled) setGpsPermission(status.state);
        };
      })
      .catch(() => {
        // Ignore browsers that reject geolocation permission queries
      });

    return () => {
      cancelled = true;
      if (statusRef) {
        statusRef.onchange = null;
      }
    };
  }, []);

  useEffect(() => {
    projectionModeRef.current = projectionMode;
  }, [projectionMode]);

  useEffect(() => {
    getPaddingRef.current = getPadding;
  }, [getPadding]);

  useEffect(() => {
    isAddModeRef.current = isAddMode;
  }, [isAddMode]);

  useEffect(() => {
    return () => {
      if (locateTimerRef.current) {
        clearTimeout(locateTimerRef.current);
      }
    };
  }, []);

  const clearLocateError = useCallback(() => {
    if (locateTimerRef.current) {
      clearTimeout(locateTimerRef.current);
      locateTimerRef.current = null;
    }
    setLocateError(null);
  }, []);

  const scheduleLocateErrorClear = useCallback(() => {
    if (locateTimerRef.current) {
      clearTimeout(locateTimerRef.current);
    }
    locateTimerRef.current = setTimeout(() => {
      setLocateError(null);
      locateTimerRef.current = null;
    }, 5000);
  }, []);

  const applyProjection = useCallback((mode) => {
    const map = mapInstanceRef.current;
    const projection =
      mode === "globe"
        ? { type: "globe", name: "globe" }
        : { type: "mercator", name: "mercator" };

    const currentProjection = map?.getProjection?.();
    const currentType =
      typeof currentProjection === "string"
        ? currentProjection
        : currentProjection?.type || currentProjection?.name;

    if (!map || typeof map.setProjection !== "function") return;
    if (currentType === projection.type) return;

    const performSet = () => {
      try {
        map.setProjection(projection);
      } catch (error) {
        console.error("[useMapControls] setProjection failed", error);
      }
    };

    if (!map.isStyleLoaded || map.isStyleLoaded()) {
      performSet();
    } else {
      map.once("style.load", performSet);
    }
  }, []);

  useEffect(() => {
    applyProjection(projectionMode);
  }, [applyProjection, projectionMode]);

  const updateZoomState = useCallback((map) => {
    if (!map || typeof map.getZoom !== "function") return;
    const zoom = map.getZoom();
    const minZoom = typeof map.getMinZoom === "function" ? map.getMinZoom() : 0;
    const maxZoom = typeof map.getMaxZoom === "function" ? map.getMaxZoom() : 22;
    setCanZoomIn(zoom < maxZoom - 0.01);
    setCanZoomOut(zoom > minZoom + 0.01);
  }, []);

  const handleMapReady = useCallback(
    (map) => {
      const previous = mapInstanceRef.current;
      if (previous && styleLoadHandlerRef.current) {
        previous.off("style.load", styleLoadHandlerRef.current);
      }
      if (previous && zoomHandlerRef.current) {
        previous.off("zoom", zoomHandlerRef.current);
        previous.off("zoomend", zoomHandlerRef.current);
      }

      mapInstanceRef.current = map;
      if (!map) {
        styleLoadHandlerRef.current = null;
        zoomHandlerRef.current = null;
        return;
      }

      const onStyleLoad = () => applyProjection(projectionModeRef.current);
      styleLoadHandlerRef.current = onStyleLoad;
      map.on("style.load", onStyleLoad);
      applyProjection(projectionModeRef.current);

      const onZoomChange = () => updateZoomState(map);
      zoomHandlerRef.current = onZoomChange;
      map.on("zoom", onZoomChange);
      map.on("zoomend", onZoomChange);
      updateZoomState(map);
    },
    [applyProjection, updateZoomState]
  );

  const handleZoomIn = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map || typeof map.zoomIn !== "function") return;
    map.zoomIn({ duration: 250 });
  }, []);

  const handleZoomOut = useCallback(() => {
    const map = mapInstanceRef.current;
    if (!map || typeof map.zoomOut !== "function") return;
    map.zoomOut({ duration: 250 });
  }, []);

  const getMapCenter = useCallback(() => {
    const center = mapInstanceRef.current?.getCenter?.();
    if (center && Number.isFinite(center.lat) && Number.isFinite(center.lng)) {
      return { lat: center.lat, lng: center.lng };
    }
    return { lat: 23, lng: 12 };
  }, []);

  const centerOnCoords = useCallback((lat, lng) => {
    const map = mapInstanceRef.current;
    if (!map || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const padding = getPaddingRef.current?.() || undefined;
    const targetZoom = Math.max(
      map.getZoom(),
      isAddModeRef.current ? 13.5 : 11
    );
    map.easeTo({
      center: [lng, lat],
      zoom: targetZoom,
      ...(padding ? { padding } : {}),
      duration: 750,
      essential: true,
    });
  }, []);

  const handleLocateMe = useCallback(
    (onSuccessCoords = null, onError = null) => {
      clearLocateError();

      if (typeof navigator === "undefined" || !navigator.geolocation) {
        setLocateError("Location is not supported by this browser.");
        scheduleLocateErrorClear();
        if (typeof onError === "function") {
          onError(null);
        }
        return;
      }

      setLocating(true);
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const { lng, lat } = clampLatLng(
            Number(position.coords.longitude),
            Number(position.coords.latitude)
          );
          setGpsCoords({ lat, lng });
          setGpsPermission("granted");
          centerOnCoords(lat, lng);
          if (typeof onSuccessCoords === "function") {
            onSuccessCoords({ lat, lng });
          }
          setLocating(false);
        },
        (error) => {
          if (error?.code === 1) {
            setGpsPermission("denied");
          }
          const message =
            error?.code === 1
              ? "Location access was denied. You can search for a city or pan the map manually."
              : "Couldn't determine your location right now.";
          setLocateError(message);
          setLocating(false);
          scheduleLocateErrorClear();
          if (typeof onError === "function") {
            onError(error);
          }
        },
        {
          enableHighAccuracy: false,
          timeout: 8000,
          maximumAge: 60000,
        }
      );
    },
    [centerOnCoords, clearLocateError, scheduleLocateErrorClear]
  );

  const handleSelectPlace = useCallback((place, options = {}) => {
    const map = mapInstanceRef.current;
    if (!map || !place) return;
    if (!Number.isFinite(place.lat) || !Number.isFinite(place.lng)) return;

    const padding =
      options?.padding ||
      getPaddingRef.current?.() || {
        top: 64,
        bottom: 64,
        left: 32,
        right: 32,
      };

    const container = map.getContainer?.();
    const viewportWidth =
      container?.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 1024);
    const viewportHeight =
      container?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 768);
    const mapMinZoom = typeof map.getMinZoom === "function" ? map.getMinZoom() : 2;
    const mapMaxZoom = typeof map.getMaxZoom === "function" ? map.getMaxZoom() : 17;
    const maxZoom = Math.min(mapMaxZoom, isAddModeRef.current ? 14 : 12.5);

    const target = computePlaceCameraTarget(place, {
      viewportWidth,
      viewportHeight,
      padding,
      minZoom: mapMinZoom,
      maxZoom,
      isAddMode: isAddModeRef.current,
    });
    if (!target) return;

    map.easeTo({
      center: target.center,
      zoom: target.zoom,
      padding,
      duration: 700,
      essential: true,
    });
  }, []);

  return {
    mapInstanceRef,
    handleMapReady,
    handleZoomIn,
    handleZoomOut,
    canZoomIn,
    canZoomOut,
    handleLocateMe,
    centerOnCoords,
    locating,
    locateError,
    clearLocateError,
    handleSelectPlace,
    applyProjection,
    getMapCenter,
    gpsCoords,
    gpsPermission,
  };
}

export default useMapControls;
