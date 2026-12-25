import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { supabaseConfigError } from "./supabaseClient";

import ConfigErrorNotice from "./components/ConfigErrorNotice";
import MapView from "./components/MapView";
import PolicyModal from "./components/PolicyModal";
import TitleCard from "./components/TitleCard";
import ActiveFilterChips from "./components/ActiveFilterChips";
import PinListView from "./components/PinListView";
import ErrorStack from "./components/ErrorStack";
import Panel from "./components/Panel";
import PanelContent from "./components/PanelContent";
import PinInfoPanel from "./components/PinInfoPanel";
import PinCard from "./components/PinCard";
import ReportPinButton from "./components/ReportPinButton";
import FeedbackModal from "./components/FeedbackModal";
import SubmitConfirmationModal from "./components/SubmitConfirmationModal";
import ZoomControls from "./components/ZoomControls";
import privacyPolicyContent from "../PrivacyPolicy.md?raw";
import termsContent from "../ToS.md?raw";

import {
  useViewport,
  useBubbleOptions,
  usePins,
  useFilters,
  useOrderedOptions,
  usePinForm,
  usePanelState,
  usePolicyModal,
  useMapControls,
} from "./hooks";

import {
  AppProvider,
  PinFormProvider,
  FilterProvider,
  FeedbackProvider,
} from "./context";
import { computeFacetCounts } from "./utils/filterUtils";

const pinApprovalScore = (pin) => {
  const approvedAtMs = parseApprovedAtMs(pin?.approved_at ?? pin?.approvedAt ?? pin?.approvedAtMs);
  const fallbackScore = typeof pin.id === "number" ? pin.id : 0;
  return Number.isFinite(approvedAtMs) ? approvedAtMs : fallbackScore;
};

const parseApprovedAtMs = (value) => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    const isoLike = trimmed.replace(" ", "T");
    let ms = Date.parse(isoLike);
    if (!Number.isFinite(ms)) {
      const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?$/.exec(
        trimmed
      );
      if (match) {
        const [, ymd, hms, offHour, offMin] = match;
        const offset = `${offHour}:${offMin || "00"}`;
        ms = Date.parse(`${ymd}T${hms}${offset}`);
      } else {
        ms = Date.parse(`${isoLike}Z`);
      }
    }
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
};

/**
 * Inner component that uses the feedback context
 */
function AppContent({
  hasTurnstileSession = false,
  isRememberedDevice = false,
  onForgetDevice = null,
}) {
  // UI state for selected pin and location
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [crosshairLocation, setCrosshairLocation] = useState(null);
  const [selectedPin, setSelectedPin] = useState(null);
  const [pinCloseRestoreToken, setPinCloseRestoreToken] = useState(0);
  const [projectionMode, setProjectionMode] = useState("mercator");
  const [gpsEnabled, setGpsEnabled] = useState(() => {
    try {
      return typeof window !== "undefined" && window.localStorage?.getItem("community-map:gps-enabled") === "true";
    } catch {
      return false;
    }
  });
  const [viewMode, setViewMode] = useState("map");
  const [listSort, setListSort] = useState("newest");
  const [searchedPlaceOrigin, setSearchedPlaceOrigin] = useState(null);
  const [mapCenterOrigin, setMapCenterOrigin] = useState(null);

  // Initialize hooks
  useViewport();

  const bubbleOptionsHook = useBubbleOptions({ enabled: hasTurnstileSession });
  const {
    bubbleOptions,
    customInterestOptions,
    isInterestApproved,
    getApprovedInterestLabel,
    handleCustomOption,
  } = bubbleOptionsHook;

  const filtersHook = useFilters();
  const {
    filters,
    filtersActive,
    activeFilterCount,
    ageRangeStyle,
    handleFilterChange,
    handleAgeRangeChange,
    addInterestFilter,
    removeFilterChip,
    clearFilters,
  } = filtersHook;

  // Pins hook needs filters and isInterestApproved
  const pinsHook = usePins(filters, isInterestApproved, hasTurnstileSession, getApprovedInterestLabel);
  const {
    pins,
    traitFilteredPins,
    filteredPins,
    pendingPins,
    loadingPins,
    pinsError,
    approvedPinsCount,
    pendingPinsLabel,
    pendingPinsError,
    interestPopularity,
    contactPopularity,
    refreshPendingPins,
  } = pinsHook;

  // Ordered options based on popularity
  const { orderedInterestOptions, orderedContactOptions } = useOrderedOptions(
    bubbleOptions,
    interestPopularity,
    contactPopularity
  );

  // Pin form hook
  const pinFormHook = usePinForm({
    selectedLocation,
    setSelectedLocation,
    refreshPendingPins,
    orderedInterestOptions,
    customInterestOptions,
    interestPopularity,
  });
  const {
    form,
    setSubmitMsg,
    setSubmitError,
    hasSubmitted,
    pendingSubmission,
    submitting,
    submitError,
    submitMsg,
    confirmSubmission,
    cancelConfirmation,
    autofillLocation,
  } = pinFormHook;

  // Panel state hook
  const panelStateHook = usePanelState({ selectedLocation, hasSubmitted });
  const {
    activePanel,
    panelPlacement,
    showFullAddForm,
    setShowFullAddForm,
    titleCardBounds,
    titleCardHeight,
    titleCardRef,
    togglePanel: rawTogglePanel,
    openAddPanel: rawOpenAddPanel,
    closePanel,
  } = panelStateHook;

  const togglePanel = useCallback((panel) => {
    rawTogglePanel(panel);
    if (activePanel !== panel) {
      setSelectedPin(null);
    }
  }, [rawTogglePanel, activePanel]);

  const openAddPanel = useCallback(() => {
    rawOpenAddPanel();
    setSelectedPin(null);
  }, [rawOpenAddPanel]);

  useEffect(() => {
    if (pendingSubmission) {
      closePanel();
    }
  }, [pendingSubmission, closePanel]);

  const confirmationPin = pendingSubmission?.previewPin;
  const confirmationOpen = Boolean(pendingSubmission);
  const confirmationSubmitted = Boolean(pendingSubmission?.submitted);
  const showContactWarning = pendingSubmission ? !pendingSubmission.hasContactInfo : false;

  const handleConfirmationCancel = useCallback(() => {
    cancelConfirmation();
    openAddPanel();
    setShowFullAddForm(true);
  }, [cancelConfirmation, openAddPanel, setShowFullAddForm]);

  const handleConfirmationClose = useCallback(() => {
    cancelConfirmation();
  }, [cancelConfirmation]);

  const pinPanelRef = useRef(null);
  const [pinPanelBounds, setPinPanelBounds] = useState(null);
  const activePanelRef = useRef(null);
  const [activePanelBounds, setActivePanelBounds] = useState(null);
  const [mapErrorMessage, setMapErrorMessage] = useState(null);

  const isMobileCrosshairAdd =
    panelPlacement === "bottom" && activePanel === "add" && !hasSubmitted && !showFullAddForm;

  const getMapPadding = useCallback(() => {
    const vh =
      typeof window !== "undefined" ? window.visualViewport?.height || window.innerHeight || 800 : 800;
    if (panelPlacement === "bottom") {
      const targetBounds = pinPanelBounds || activePanelBounds;
      const bottomPad =
        targetBounds && typeof targetBounds.top === "number" ? Math.max(0, vh - targetBounds.top) : 0;
      return {
        top: Math.max(16, titleCardBounds?.bottom || 0),
        bottom: bottomPad,
        left: 16,
        right: 16,
      };
    }
    const leftPanel = pinPanelBounds || activePanelBounds;
    return {
      top: 18,
      bottom: 18,
      left: leftPanel?.right ? leftPanel.right + 18 : 18,
      right: 18,
    };
  }, [activePanelBounds, panelPlacement, pinPanelBounds, titleCardBounds?.bottom]);

  const {
    handleMapReady,
    handleZoomIn,
    handleZoomOut,
    canZoomIn,
    canZoomOut,
    handleLocateMe,
    centerOnCoords,
    locating,
    locateError,
    handleSelectPlace,
    applyProjection,
    getMapCenter,
    gpsCoords,
    gpsPermission,
  } = useMapControls({
    projectionMode,
    isAddMode: activePanel === "add" && !hasSubmitted,
    getPadding: getMapPadding,
  });

  // Debounced reverse-geocoding for the center crosshair pin picker on mobile
  useEffect(() => {
    if (!isMobileCrosshairAdd || !crosshairLocation) return undefined;
    const timerId = setTimeout(() => {
      autofillLocation(crosshairLocation.lat, crosshairLocation.lng);
    }, 450);
    return () => clearTimeout(timerId);
  }, [autofillLocation, crosshairLocation, isMobileCrosshairAdd]);

  const handleConfirmCrosshair = useCallback(() => {
    if (!crosshairLocation || hasSubmitted) return;
    setSelectedPin(null);
    setSelectedLocation({ lat: crosshairLocation.lat, lng: crosshairLocation.lng });
    setSubmitMsg(null);
    setSubmitError(null);
    autofillLocation(crosshairLocation.lat, crosshairLocation.lng);
    setShowFullAddForm(true);
  }, [
    autofillLocation,
    crosshairLocation,
    hasSubmitted,
    setShowFullAddForm,
    setSubmitError,
    setSubmitMsg,
  ]);

  // Map interaction handlers
  const handleMapClick = useCallback(
    (lngLat) => {
      if (hasSubmitted) return;

      setSelectedPin(null);
      setSelectedLocation({ lng: lngLat.lng, lat: lngLat.lat });
      if (!hasSubmitted) {
        setSubmitMsg(null);
      }
      setSubmitError(null);
      autofillLocation(lngLat.lat, lngLat.lng);
    },
    [autofillLocation, hasSubmitted, setSubmitMsg, setSubmitError]
  );

  const handlePinSelect = useCallback((pin) => {
    setSelectedPin(pin);
    closePanel();
  }, [closePanel]);

  const handleClosePinCard = useCallback(() => {
    setSelectedPin(null);
    setPinCloseRestoreToken((prev) => prev + 1);
  }, []);

  const toggleProjectionMode = useCallback(() => {
    setProjectionMode((prev) => {
      const next = prev === "globe" ? "mercator" : "globe";
      applyProjection(next);
      return next;
    });
  }, [applyProjection]);

  // Persist device location (GPS) preference
  useEffect(() => {
    try {
      window.localStorage?.setItem("community-map:gps-enabled", gpsEnabled ? "true" : "false");
    } catch {
      // Ignore storage errors
    }
  }, [gpsEnabled]);

  const placePinAtCoords = useCallback(
    (coords) => {
      if (!coords || hasSubmitted) return;
      setSelectedPin(null);
      setSelectedLocation({ lat: coords.lat, lng: coords.lng });
      setSubmitMsg(null);
      setSubmitError(null);
      autofillLocation(coords.lat, coords.lng);
    },
    [autofillLocation, hasSubmitted, setSubmitError, setSubmitMsg]
  );

  const handleToggleGps = useCallback(() => {
    setGpsEnabled((prev) => {
      const next = !prev;
      if (next) {
        if (gpsCoords) {
          centerOnCoords(gpsCoords.lat, gpsCoords.lng);
          if (activePanel === "add" && !hasSubmitted) {
            placePinAtCoords(gpsCoords);
          }
        } else {
          handleLocateMe(
            (coords) => {
              if (activePanel === "add" && !hasSubmitted) {
                placePinAtCoords(coords);
              }
            },
            (error) => {
              if (!error || error.code === 1) {
                setGpsEnabled(false);
              }
            }
          );
        }
      }
      return next;
    });
  }, [activePanel, centerOnCoords, gpsCoords, handleLocateMe, hasSubmitted, placePinAtCoords]);

  // Auto-place add-pin location when GPS setting is enabled and Add panel opens
  useEffect(() => {
    if (activePanel !== "add" || hasSubmitted || !gpsEnabled || selectedLocation) {
      return undefined;
    }
    if (gpsCoords) {
      centerOnCoords(gpsCoords.lat, gpsCoords.lng);
      const frameId = requestAnimationFrame(() => {
        placePinAtCoords(gpsCoords);
      });
      return () => cancelAnimationFrame(frameId);
    }
    handleLocateMe(
      (coords) => {
        placePinAtCoords(coords);
      },
      (error) => {
        if (!error || error.code === 1) {
          setGpsEnabled(false);
        }
      }
    );
    return undefined;
  }, [
    activePanel,
    centerOnCoords,
    gpsCoords,
    gpsEnabled,
    handleLocateMe,
    hasSubmitted,
    placePinAtCoords,
    selectedLocation,
  ]);

  // Policy modal hook
  const { policyModal, openPolicy, closePolicy } = usePolicyModal();

  // Computed values
  const visibleSelectedPin = selectedPin
    ? filteredPins.find((pin) => pin.id === selectedPin.id) || null
    : null;
  const visibleSelectedPinId = visibleSelectedPin?.id;

  const newestApprovedPin = useMemo(() => {
    if (!filteredPins || filteredPins.length === 0) return null;

    let newest = null;
    let newestScore = -Infinity;

    filteredPins.forEach((pin) => {
      const score = pinApprovalScore(pin);
      if (score > newestScore) {
        newestScore = score;
        newest = pin;
      }
    });

    return newest;
  }, [filteredPins]);

  const handleBrowseLatestPin = useCallback(() => {
    if (!newestApprovedPin) return;
    setSelectedPin(newestApprovedPin);
    cancelConfirmation();
    closePanel();
  }, [cancelConfirmation, closePanel, newestApprovedPin]);

  const approvedPinsOrdered = useMemo(() => {
    return [...filteredPins]
      .map((pin) => ({ pin, score: pinApprovalScore(pin) }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.pin);
  }, [filteredPins]);

  const navigatePin = useCallback(
    (direction) => {
      if (!approvedPinsOrdered.length) return;
      let currentIndex = approvedPinsOrdered.findIndex((pin) => pin.id === visibleSelectedPinId);
      if (currentIndex === -1) {
        currentIndex = 0;
      }
      const nextIndex =
        (currentIndex + direction + approvedPinsOrdered.length) % approvedPinsOrdered.length;
      const nextPin = approvedPinsOrdered[nextIndex];
      if (!nextPin) return;
      setSelectedPin(nextPin);
      closePanel();
    },
    [approvedPinsOrdered, closePanel, visibleSelectedPinId]
  );

  const handleNextPin = useCallback(() => navigatePin(1), [navigatePin]);
  const handlePrevPin = useCallback(() => navigatePin(-1), [navigatePin]);
  const canNavigatePins = approvedPinsOrdered.length > 1;

  useEffect(() => {
    const node = pinPanelRef.current;
    let frameId = null;

    const updateBounds = () => {
      if (!pinPanelRef.current) return;
      const rect = pinPanelRef.current.getBoundingClientRect();
      setPinPanelBounds({
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        width: rect.width,
      });
    };

    if (!node) {
      frameId = requestAnimationFrame(() => setPinPanelBounds(null));
      return () => {
        if (frameId) cancelAnimationFrame(frameId);
      };
    }

    frameId = requestAnimationFrame(updateBounds);

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateBounds) : null;
    resizeObserver?.observe(node);

    window.addEventListener("resize", updateBounds);
    window.visualViewport?.addEventListener("resize", updateBounds);

    return () => {
      if (frameId) cancelAnimationFrame(frameId);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateBounds);
      window.visualViewport?.removeEventListener("resize", updateBounds);
    };
  }, [visibleSelectedPin, panelPlacement]);

  useEffect(() => {
    const node = activePanelRef.current;
    let frameId = null;

    const updateBounds = () => {
      if (!activePanelRef.current) return;
      const rect = activePanelRef.current.getBoundingClientRect();
      setActivePanelBounds({
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        width: rect.width,
      });
    };

    if (!node) {
      frameId = requestAnimationFrame(() => setActivePanelBounds(null));
      return () => {
        if (frameId) cancelAnimationFrame(frameId);
      };
    }

    frameId = requestAnimationFrame(updateBounds);

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateBounds) : null;
    resizeObserver?.observe(node);

    window.addEventListener("resize", updateBounds);
    window.visualViewport?.addEventListener("resize", updateBounds);

    return () => {
      if (frameId) cancelAnimationFrame(frameId);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", updateBounds);
      window.visualViewport?.removeEventListener("resize", updateBounds);
    };
  }, [activePanel, panelPlacement, showFullAddForm]);


  const policyTitle = policyModal === "tos" ? "Terms of Service" : "Privacy Policy";
  const policyContent = policyModal === "tos" ? termsContent : privacyPolicyContent;

  // Build context values
  const appContextValue = useMemo(() => ({
    bubbleOptions,
    isInterestApproved,
    handleCustomOption,
    orderedInterestOptions,
    orderedContactOptions,
    panelPlacement,
    showFullAddForm,
    setShowFullAddForm,
    openAddPanel,
    closePanel,
    crosshairLocation,
    onConfirmCrosshair: handleConfirmCrosshair,
    gpsEnabled,
    locating,
  }), [
    bubbleOptions,
    isInterestApproved,
    handleCustomOption,
    orderedInterestOptions,
    orderedContactOptions,
    panelPlacement,
    showFullAddForm,
    setShowFullAddForm,
    openAddPanel,
    closePanel,
    crosshairLocation,
    handleConfirmCrosshair,
    gpsEnabled,
    locating,
  ]);

  const pinFormContextValue = useMemo(() => ({
    ...pinFormHook,
    selectedLocation,
  }), [pinFormHook, selectedLocation]);

  const handleFindPlaceSelect = useCallback(
    (place) => {
      const willCloseBottomSheet = viewMode !== "list" && panelPlacement === "bottom";
      const targetPadding = willCloseBottomSheet
        ? {
            top: Math.max(16, titleCardBounds?.bottom || 0),
            bottom: 24,
            left: 16,
            right: 16,
          }
        : undefined;

      handleSelectPlace(place, targetPadding ? { padding: targetPadding } : undefined);
      setSearchedPlaceOrigin({
        lat: place.lat,
        lng: place.lng,
        label: place.label,
        sublabel: place.sublabel || null,
      });
      if (viewMode === "list") {
        setListSort("searched_place");
      } else if (willCloseBottomSheet) {
        closePanel();
      }
    },
    [closePanel, handleSelectPlace, panelPlacement, titleCardBounds?.bottom, viewMode]
  );

  const handleApplySearchQuery = useCallback(
    (query) => {
      handleFilterChange("searchQuery", query);
    },
    [handleFilterChange]
  );

  const handleOpenListMode = useCallback(() => {
    setViewMode("list");
    if (panelPlacement === "bottom") {
      closePanel();
    }
    setMapCenterOrigin(getMapCenter());
  }, [closePanel, getMapCenter, panelPlacement]);

  const handleViewMatchingInList = useCallback(
    (query) => {
      handleFilterChange("searchQuery", query);
      setMapCenterOrigin(getMapCenter());
      setViewMode("list");
      closePanel();
    },
    [closePanel, getMapCenter, handleFilterChange]
  );

  const handleChangeListSort = useCallback(
    (nextSort) => {
      if (nextSort === "newest") {
        setListSort("newest");
        return;
      }
      if (nextSort === "searched_place") {
        if (searchedPlaceOrigin) {
          setListSort("searched_place");
        }
        return;
      }
      if (nextSort === "map_center") {
        setMapCenterOrigin(getMapCenter());
        setListSort("map_center");
        return;
      }
      if (nextSort === "gps") {
        if (gpsCoords) {
          setListSort("gps");
        } else if (gpsPermission !== "denied" && gpsPermission !== "unsupported") {
          handleLocateMe(() => {
            setListSort("gps");
          });
        }
      }
    },
    [getMapCenter, gpsCoords, gpsPermission, handleLocateMe, searchedPlaceOrigin]
  );

  const handleShowPinOnMap = useCallback(
    (pin) => {
      setViewMode("map");
      setSelectedPin(pin);
      closePanel();
    },
    [closePanel]
  );

  const filterFacetCounts = useMemo(
    () =>
      computeFacetCounts(
        pins,
        filters,
        {
          genders: bubbleOptions.gender_identity,
          seeking: bubbleOptions.seeking,
          interest_tags: orderedInterestOptions,
          contact_methods: orderedContactOptions,
        },
        isInterestApproved,
        getApprovedInterestLabel
      ),
    [
      bubbleOptions.gender_identity,
      bubbleOptions.seeking,
      filters,
      getApprovedInterestLabel,
      isInterestApproved,
      orderedContactOptions,
      orderedInterestOptions,
      pins,
    ]
  );

  const relevantInterestOptions = useMemo(() => {
    const indexMap = new Map(orderedInterestOptions.map((item, idx) => [item, idx]));
    return [...orderedInterestOptions].sort((a, b) => {
      const countDiff =
        (filterFacetCounts.interest_tags.get(b) || 0) -
        (filterFacetCounts.interest_tags.get(a) || 0);
      if (countDiff !== 0) return countDiff;
      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });
  }, [filterFacetCounts.interest_tags, orderedInterestOptions]);

  const relevantContactOptions = useMemo(() => {
    const indexMap = new Map(orderedContactOptions.map((item, idx) => [item, idx]));
    return [...orderedContactOptions].sort((a, b) => {
      const countDiff =
        (filterFacetCounts.contact_methods.get(b) || 0) -
        (filterFacetCounts.contact_methods.get(a) || 0);
      if (countDiff !== 0) return countDiff;
      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });
  }, [filterFacetCounts.contact_methods, orderedContactOptions]);

  const filterContextValue = useMemo(() => ({
    ...filtersHook,
    orderedInterestOptions: relevantInterestOptions,
    orderedContactOptions: relevantContactOptions,
    filterFacetCounts,
    searchablePins: traitFilteredPins,
    filteredPinsCount: filteredPins.length,
    totalPinsCount: approvedPinsCount,
    isInterestApproved,
    getApprovedInterestLabel,
    onSelectPin: handlePinSelect,
    onSelectPlace: handleFindPlaceSelect,
    onApplySearchQuery: handleApplySearchQuery,
    onOpenListMode: handleOpenListMode,
    onViewMatchingInList: handleViewMatchingInList,
  }), [
    filtersHook,
    relevantInterestOptions,
    relevantContactOptions,
    filterFacetCounts,
    traitFilteredPins,
    filteredPins.length,
    approvedPinsCount,
    isInterestApproved,
    getApprovedInterestLabel,
    handlePinSelect,
    handleFindPlaceSelect,
    handleApplySearchQuery,
    handleOpenListMode,
    handleViewMatchingInList,
  ]);

  const appErrors = useMemo(() => {
    const errors = [];
    if (mapErrorMessage) {
      errors.push({ id: "map", source: "Map", message: mapErrorMessage });
    }
    if (locateError) {
      errors.push({ id: "locate", source: "Location", message: locateError });
    }
    if (pinsError) {
      errors.push({ id: "pins", source: "Pins", message: pinsError });
    }
    if (pendingPinsError) {
      errors.push({
        id: "pendingPins",
        source: "Pending pins",
        message: pendingPinsError,
      });
    }
    return errors;
  }, [locateError, mapErrorMessage, pendingPinsError, pinsError]);

  const handleMapError = useCallback((message) => {
    setMapErrorMessage(message || null);
  }, []);

  const currentViewportHeight =
    typeof window !== "undefined" ? window.visualViewport?.height || window.innerHeight || 800 : 800;
  const mobileBottomBounds = panelPlacement === "bottom" ? pinPanelBounds || activePanelBounds : null;
  const hideZoomControls =
    panelPlacement === "bottom" &&
    ((activePanel === "add" && showFullAddForm) ||
      Boolean(mobileBottomBounds && mobileBottomBounds.height > currentViewportHeight * 0.68));
  const zoomControlsStyle =
    panelPlacement === "bottom" && mobileBottomBounds && !hideZoomControls
      ? {
          bottom: `calc(${Math.max(0, Math.round(currentViewportHeight - mobileBottomBounds.top))}px + 12px)`,
        }
      : undefined;

  return (
    <AppProvider value={appContextValue}>
      <PinFormProvider value={pinFormContextValue}>
        <FilterProvider value={filterContextValue}>
          <div className="app-shell">
            <MapView
              pins={filteredPins}
              pendingPins={filtersActive ? [] : pendingPins}
              onMapClick={handleMapClick}
              onPinSelect={handlePinSelect}
              pendingLocation={
                !isMobileCrosshairAdd && !hasSubmitted && activePanel === "add"
                  ? selectedLocation
                  : null
              }
              pendingIcon={!hasSubmitted && activePanel === "add" ? form.icon : null}
              selectedPinId={visibleSelectedPin?.id}
              pinCloseRestoreToken={pinCloseRestoreToken}
              enableAddMode={activePanel === "add" && !hasSubmitted}
              crosshairMode={isMobileCrosshairAdd}
              crosshairIcon={form.icon || "📍"}
              onCrosshairLocationChange={setCrosshairLocation}
              crosshairRadiusLocation={isMobileCrosshairAdd ? crosshairLocation : null}
              panelPlacement={panelPlacement}
              titleCardBounds={titleCardBounds}
              pinPanelBounds={pinPanelBounds}
              activePanelBounds={activePanelBounds}
              onMapReady={handleMapReady}
              projection={projectionMode}
              onMapError={handleMapError}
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
                ref={titleCardRef}
                activePanel={activePanel}
                onTogglePanel={togglePanel}
                projectionMode={projectionMode}
                onToggleProjection={toggleProjectionMode}
                gpsEnabled={gpsEnabled}
                onToggleGps={handleToggleGps}
              />

              {panelPlacement === "bottom" && viewMode === "map" && filtersActive && activePanel !== "filter" && (
                <ActiveFilterChips
                  floating
                  filters={filters}
                  onRemoveChip={removeFilterChip}
                  onClearAll={clearFilters}
                  matchCount={filteredPins.length}
                  totalCount={approvedPinsCount}
                />
              )}

              <ErrorStack errors={appErrors} />

              {activePanel && panelPlacement === "side" && (
                <Panel
                  ref={activePanelRef}
                  activePanel={activePanel}
                  placement={panelPlacement}
                  showFullAddForm={showFullAddForm}
                  titleCardHeight={titleCardHeight}
                  hideHeader={activePanel === "filter"}
                  onClose={closePanel}
                >
                  <PanelContent
                    activePanel={activePanel}
                    panelPlacement={panelPlacement}
                    showFullAddForm={showFullAddForm}
                    loadingPins={loadingPins}
                    approvedPinsCount={approvedPinsCount}
                    pendingPinsLabel={pendingPinsLabel}
                    pinsError={pinsError}
                    onOpenPolicy={openPolicy}
                    onBrowseLatestPin={handleBrowseLatestPin}
                    canBrowsePins={Boolean(newestApprovedPin)}
                    isRememberedDevice={isRememberedDevice}
                    onForgetDevice={onForgetDevice}
                  />
              </Panel>
            )}

              {panelPlacement === "side" && visibleSelectedPin && (
                <PinCard
                  pin={visibleSelectedPin}
                  placement="side"
                  onClose={handleClosePinCard}
                  onPrevPin={handlePrevPin}
                  onNextPin={handleNextPin}
                  navDisabled={!canNavigatePins}
                  reportButton={<ReportPinButton pin={visibleSelectedPin} />}
                >
                  <PinInfoPanel
                    pin={visibleSelectedPin}
                    isInterestApproved={isInterestApproved}
                    getApprovedInterestLabel={getApprovedInterestLabel}
                  />
                </PinCard>
              )}

              {panelPlacement === "side" && viewMode === "map" && filtersActive && !activePanel && (
                <ActiveFilterChips
                  floating
                  filters={filters}
                  onRemoveChip={removeFilterChip}
                  onClearAll={clearFilters}
                  matchCount={filteredPins.length}
                  totalCount={approvedPinsCount}
                />
              )}
            </div>

            {activePanel && panelPlacement === "bottom" && (
              <Panel
                ref={activePanelRef}
                activePanel={activePanel}
                placement={panelPlacement}
                showFullAddForm={showFullAddForm}
                titleCardHeight={titleCardHeight}
                titleCardBottom={titleCardBounds.bottom}
                draggable={activePanel !== "add" || showFullAddForm}
                defaultSnap={activePanel === "add" && showFullAddForm ? "full" : "half"}
                hideHeader={activePanel === "filter"}
                onClose={closePanel}
              >
                <PanelContent
                  activePanel={activePanel}
                  panelPlacement={panelPlacement}
                  showFullAddForm={showFullAddForm}
                  loadingPins={loadingPins}
                  approvedPinsCount={approvedPinsCount}
                  pendingPinsLabel={pendingPinsLabel}
                  pinsError={pinsError}
                  onOpenPolicy={openPolicy}
                  onBrowseLatestPin={handleBrowseLatestPin}
                  canBrowsePins={Boolean(newestApprovedPin)}
                  isRememberedDevice={isRememberedDevice}
                  onForgetDevice={onForgetDevice}
                />
              </Panel>
            )}

            {panelPlacement === "bottom" && visibleSelectedPin && (
                <PinCard
                  pin={visibleSelectedPin}
                  placement="bottom"
                  panelRef={pinPanelRef}
                  titleCardBottom={titleCardBounds.bottom}
                  onClose={handleClosePinCard}
                  onPrevPin={handlePrevPin}
                  onNextPin={handleNextPin}
                  navDisabled={!canNavigatePins}
                  reportButton={<ReportPinButton pin={visibleSelectedPin} />}
                >
                  <PinInfoPanel
                    pin={visibleSelectedPin}
                    isInterestApproved={isInterestApproved}
                    getApprovedInterestLabel={getApprovedInterestLabel}
                  />
                </PinCard>
              )}

            {viewMode === "list" && (
              <PinListView
                pins={approvedPinsOrdered}
                traitFilteredPins={traitFilteredPins}
                totalPinsCount={approvedPinsCount}
                loadingPins={loadingPins}
                sortBy={listSort}
                onChangeSort={handleChangeListSort}
                searchedPlaceOrigin={searchedPlaceOrigin}
                mapCenterOrigin={mapCenterOrigin}
                gpsCoords={gpsCoords}
                gpsPermission={gpsPermission}
                gpsEnabled={Boolean(gpsCoords) || gpsPermission === "granted"}
                locating={locating}
                locateError={locateError}
                onViewOnMap={() => setViewMode("map")}
                onShowPinOnMap={handleShowPinOnMap}
                isInterestApproved={isInterestApproved}
                getApprovedInterestLabel={getApprovedInterestLabel}
                filters={filters}
                filtersActive={filtersActive}
                activeFilterCount={activeFilterCount}
                orderedInterestOptions={relevantInterestOptions}
                orderedContactOptions={relevantContactOptions}
                filterFacetCounts={filterFacetCounts}
                ageRangeStyle={ageRangeStyle}
                handleFilterChange={handleFilterChange}
                handleAgeRangeChange={handleAgeRangeChange}
                clearFilters={clearFilters}
                addInterestFilter={addInterestFilter}
                removeFilterChip={removeFilterChip}
                bubbleOptions={bubbleOptions}
                onSelectPlace={handleFindPlaceSelect}
                onApplySearchQuery={handleApplySearchQuery}
              />
            )}

            {policyModal && (
              <PolicyModal title={policyTitle} content={policyContent} onClose={closePolicy} />
            )}

            <SubmitConfirmationModal
              pin={confirmationPin}
              adminEmail={pendingSubmission?.adminEmail}
              open={confirmationOpen}
              submitted={confirmationSubmitted}
              submitting={submitting}
              onConfirm={confirmSubmission}
              onCancel={confirmationSubmitted ? handleConfirmationClose : handleConfirmationCancel}
              isInterestApproved={isInterestApproved}
              showContactWarning={!confirmationSubmitted && showContactWarning}
              errorMessage={submitError}
              successMessage={submitMsg}
              onBrowseLatestPin={handleBrowseLatestPin}
              browseDisabled={!newestApprovedPin}
            />

            <FeedbackModal />
          </div>
        </FilterProvider>
      </PinFormProvider>
    </AppProvider>
  );
}

/**
 * Main App component - wraps content with FeedbackProvider
 */
function App({
  hasTurnstileSession = false,
  isRememberedDevice = false,
  onForgetDevice = null,
}) {
  // Early return for config error
  if (supabaseConfigError) {
    return <ConfigErrorNotice message={supabaseConfigError.message} />;
  }

  return (
    <FeedbackProvider>
      <AppContent
        hasTurnstileSession={hasTurnstileSession}
        isRememberedDevice={isRememberedDevice}
        onForgetDevice={onForgetDevice}
      />
    </FeedbackProvider>
  );
}

export default App;
