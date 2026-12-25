import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Check,
  Clock,
  Compass,
  LocateFixed,
  MapPin,
  SlidersHorizontal,
  X,
} from "lucide-react";
import FilterControls from "./FilterControls";
import LocationSearchBar from "./LocationSearchBar";
import ActiveFilterChips from "./ActiveFilterChips";
import PinInfoPanel from "./PinInfoPanel";
import ReportPinButton from "./ReportPinButton";
import { calculateDistanceKm, formatApproxDistance } from "./pinUtils";
import { useBottomSheet } from "../hooks/useBottomSheet";
import { MIN_AGE, MAX_AGE } from "../constants/constants";

const PAGE_SIZE = 30;

const getSortTriggerLabel = (sortBy, searchedPlaceOrigin) => {
  if (sortBy === "searched_place" && searchedPlaceOrigin?.label) {
    return `Near ${searchedPlaceOrigin.label}`;
  }
  if (sortBy === "map_center") return "Map center";
  if (sortBy === "gps") return "My location";
  return "Newest";
};

/**
 * PinListView Component
 *
 * Full-screen scrollable list of pins with a floating, resizable top Search/Filters
 * card, unclipped Sort popover menu, and clean active filter pills.
 */
export function PinListView({
  pins = [],
  traitFilteredPins = [],
  totalPinsCount = 0,
  loadingPins = false,
  sortBy = "newest",
  onChangeSort,
  searchedPlaceOrigin = null,
  mapCenterOrigin = null,
  gpsCoords = null,
  gpsPermission = "unknown",
  gpsEnabled = false,
  locating = false,
  locateError = null,
  onViewOnMap,
  onShowPinOnMap,
  isInterestApproved,
  getApprovedInterestLabel,
  filters,
  filtersActive,
  activeFilterCount,
  orderedInterestOptions = [],
  orderedContactOptions = [],
  filterFacetCounts = null,
  ageRangeStyle,
  handleFilterChange,
  handleAgeRangeChange,
  clearFilters,
  addInterestFilter,
  removeFilterChip,
  bubbleOptions,
  onSelectPlace,
  onApplySearchQuery,
}) {
  const [showFiltersDrawer, setShowFiltersDrawer] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef(null);

  const { sheetStyle, isDragging, dragZoneProps, handleToggleSnap } = useBottomSheet({
    enabled: showFiltersDrawer,
    direction: "down",
    sheetKey: "list-filters",
    defaultSnap: "half",
    topInset: 24,
    allowSwipeDismiss: true,
    onDismiss: () => setShowFiltersDrawer(false),
    bodySelector: ".pin-list-filters-body",
  });

  useEffect(() => {
    if (!sortMenuOpen) return undefined;
    const handlePointerDown = (event) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(event.target)) {
        setSortMenuOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setSortMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [sortMenuOpen]);

  const activeOrigin =
    sortBy === "gps"
      ? gpsCoords
      : sortBy === "searched_place"
        ? searchedPlaceOrigin
        : sortBy === "map_center"
          ? mapCenterOrigin
          : null;

  const isDistanceSort =
    sortBy === "searched_place" || sortBy === "map_center" || sortBy === "gps";

  const paginationKey = `${sortBy}|${activeOrigin?.lat?.toFixed?.(3) ?? ""}|${activeOrigin?.lng?.toFixed?.(3) ?? ""}|${pins.length}|${filters.searchQuery || ""}`;
  const [paginationState, setPaginationState] = useState({
    key: paginationKey,
    count: PAGE_SIZE,
  });
  const visibleCount = paginationState.key === paginationKey ? paginationState.count : PAGE_SIZE;

  const hasTraitFilters =
    filters.genders.length > 0 ||
    filters.seeking.length > 0 ||
    filters.interest_tags.length > 0 ||
    (filters.contact_methods || []).length > 0 ||
    filters.ageRange[0] !== MIN_AGE ||
    filters.ageRange[1] !== MAX_AGE;

  const sortedEntries = useMemo(() => {
    if (isDistanceSort && activeOrigin) {
      return pins
        .map((pin, originalIndex) => ({
          pin,
          originalIndex,
          distanceKm: calculateDistanceKm(
            activeOrigin.lat,
            activeOrigin.lng,
            pin.lat,
            pin.lng
          ),
        }))
        .sort((a, b) => {
          if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
          return a.originalIndex - b.originalIndex;
        });
    }
    return pins.map((pin) => ({ pin, distanceKm: null }));
  }, [activeOrigin, isDistanceSort, pins]);

  const visibleEntries = sortedEntries.slice(0, visibleCount);
  const remaining = Math.max(0, sortedEntries.length - visibleEntries.length);

  const handleShowMore = () => {
    setPaginationState({
      key: paginationKey,
      count: visibleCount + PAGE_SIZE,
    });
  };

  const gpsBlocked = gpsPermission === "denied" || gpsPermission === "unsupported";
  const sortActive = isDistanceSort && Boolean(activeOrigin);
  const sortTriggerLabel = getSortTriggerLabel(sortBy, searchedPlaceOrigin);

  return (
    <div className="pin-list-view" role="region" aria-label="Pin list view">
      <div
        className={`pin-list-top-card ${showFiltersDrawer ? "is-sheet" : ""} ${
          isDragging ? "is-dragging" : ""
        }`}
        style={showFiltersDrawer ? sheetStyle : undefined}
      >
        <div className="pin-list-top-controls">
          <LocationSearchBar
            inlineResults
            pins={traitFilteredPins}
            interestOptions={orderedInterestOptions}
            selectedInterests={filters.interest_tags}
            filtersActive={hasTraitFilters}
            isInterestApproved={isInterestApproved}
            getApprovedInterestLabel={getApprovedInterestLabel}
            onSelectPin={onShowPinOnMap}
            onSelectPlace={onSelectPlace}
            onSelectInterest={addInterestFilter}
            onApplySearchQuery={onApplySearchQuery}
            placeholder="Search places, interests, or pins..."
            rightAction={
              <button
                type="button"
                className="close-button"
                aria-label="Close list view"
                onClick={onViewOnMap}
              >
                <X size={24} />
              </button>
            }
          />

          <div className="search-action-row">
            <span className="muted text-sm search-inline-count">
              {loadingPins
                ? "Loading pins…"
                : filtersActive
                  ? `${sortedEntries.length} of ${totalPinsCount} pins`
                  : `${sortedEntries.length} pins`}
            </span>

            <div className="sort-menu-wrap" ref={sortMenuRef}>
              <button
                type="button"
                className={`tiny-button search-action-btn ${
                  sortMenuOpen || sortActive ? "is-selected" : "subtle"
                }`}
                aria-haspopup="menu"
                aria-expanded={sortMenuOpen}
                onClick={() => setSortMenuOpen((prev) => !prev)}
              >
                <ArrowUpDown size={15} aria-hidden="true" />
                <span className="sort-btn-label">{sortTriggerLabel}</span>
              </button>

              {sortMenuOpen && (
                <div className="sort-menu" role="menu" aria-label="Sort pins">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortBy === "newest"}
                    className="settings-item"
                    onClick={() => {
                      onChangeSort("newest");
                      setSortMenuOpen(false);
                    }}
                  >
                    <span className="settings-item-left">
                      <Clock size={15} aria-hidden="true" />
                      <span className="settings-item-text">
                        <span className="settings-item-label">Newest first</span>
                        <span className="settings-item-sub">Most recently added</span>
                      </span>
                    </span>
                    {sortBy === "newest" && (
                      <Check size={15} className="sort-menu-check" aria-hidden="true" />
                    )}
                  </button>

                  {searchedPlaceOrigin && (
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={sortBy === "searched_place"}
                      className="settings-item"
                      onClick={() => {
                        onChangeSort("searched_place");
                        setSortMenuOpen(false);
                      }}
                    >
                      <span className="settings-item-left">
                        <MapPin size={15} aria-hidden="true" />
                        <span className="settings-item-text">
                          <span className="settings-item-label">
                            Closest to {searchedPlaceOrigin.label}
                          </span>
                          <span className="settings-item-sub">
                            {searchedPlaceOrigin.sublabel || "Recent location search"}
                          </span>
                        </span>
                      </span>
                      {sortBy === "searched_place" && (
                        <Check size={15} className="sort-menu-check" aria-hidden="true" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortBy === "map_center"}
                    className="settings-item"
                    onClick={() => {
                      onChangeSort("map_center");
                      setSortMenuOpen(false);
                    }}
                  >
                    <span className="settings-item-left">
                      <Compass size={15} aria-hidden="true" />
                      <span className="settings-item-text">
                        <span className="settings-item-label">Closest to map center</span>
                        <span className="settings-item-sub">Current map view</span>
                      </span>
                    </span>
                    {sortBy === "map_center" && (
                      <Check size={15} className="sort-menu-check" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={sortBy === "gps"}
                    className={`settings-item${!gpsEnabled ? " is-muted" : ""}`}
                    disabled={gpsBlocked || locating}
                    onClick={() => {
                      onChangeSort("gps");
                      setSortMenuOpen(false);
                    }}
                  >
                    <span className="settings-item-left">
                      <LocateFixed
                        size={15}
                        className={locating ? "is-spinning" : ""}
                        aria-hidden="true"
                      />
                      <span className="settings-item-text">
                        <span className="settings-item-label">Closest to my location</span>
                        <span className="settings-item-sub">
                          {gpsEnabled
                            ? "Using GPS"
                            : gpsBlocked
                              ? "Location access blocked"
                              : locating
                                ? "Finding your location…"
                                : "Tap to enable GPS"}
                        </span>
                      </span>
                    </span>
                    {sortBy === "gps" && (
                      <Check size={15} className="sort-menu-check" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <div
              className={`filter-split-btn ${
                filtersActive ? "has-active-filters" : showFiltersDrawer ? "is-open" : ""
              }`}
            >
              <button
                type="button"
                className="filter-split-main"
                aria-expanded={showFiltersDrawer}
                onClick={() => setShowFiltersDrawer((prev) => !prev)}
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="filter-badge">{activeFilterCount}</span>
                )}
              </button>
              {filtersActive && (
                <button
                  type="button"
                  className="filter-split-clear"
                  aria-label="Clear all filters"
                  title="Clear filters"
                  onClick={clearFilters}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {locateError && <p className="status error">{locateError}</p>}

          {!showFiltersDrawer && (
            <ActiveFilterChips
              filters={filters}
              onRemoveChip={removeFilterChip}
              onClearAll={clearFilters}
            />
          )}
        </div>

        {showFiltersDrawer && (
          <>
            <div className="pin-list-filters-body">
              <FilterControls
                filters={filters}
                bubbleOptions={bubbleOptions}
                orderedInterestOptions={orderedInterestOptions}
                orderedContactOptions={orderedContactOptions}
                ageRangeStyle={ageRangeStyle}
                handleFilterChange={handleFilterChange}
                handleAgeRangeChange={handleAgeRangeChange}
                filterFacetCounts={filterFacetCounts}
              />
            </div>
            <div className="top-sheet-footer-zone" {...dragZoneProps}>
              <button
                type="button"
                className="sheet-drag-handle"
                aria-label="Resize filters panel"
                onClick={handleToggleSnap}
              >
                <span className="sheet-drag-pill" aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </div>

      <div className="pin-list-scroll">
        {visibleEntries.length === 0 ? (
          <div className="pin-list-empty card">
            <h3>No pins match your current search or filters.</h3>
            <p className="muted">Try removing a filter chip or searching a broader term.</p>
            {filtersActive && (
              <button type="button" className="primary" onClick={clearFilters}>
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="pin-list-grid">
              {visibleEntries.map(({ pin, distanceKm }) => (
                <article key={pin.id ?? pin.nickname} className="pin-list-card">
                  <div className="pin-list-card-header">
                    <div className="pin-list-card-title">
                      <span className="pin-list-card-emoji" aria-hidden="true">
                        {pin.icon || "📍"}
                      </span>
                      <h3>{pin.nickname || "Unnamed pin"}</h3>
                    </div>
                    {sortActive && Number.isFinite(distanceKm) && (
                      <span className="pin-list-distance-badge">
                        {formatApproxDistance(distanceKm)}
                      </span>
                    )}
                  </div>

                  <PinInfoPanel
                    pin={pin}
                    isInterestApproved={isInterestApproved}
                    getApprovedInterestLabel={getApprovedInterestLabel}
                  />

                  <div className="pin-list-card-footer">
                    <ReportPinButton pin={pin} />
                    <button
                      type="button"
                      className="tiny-button pin-list-show-map-btn"
                      onClick={() => onShowPinOnMap(pin)}
                    >
                      <MapPin size={14} aria-hidden="true" />
                      <span>Show on map</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>

            {remaining > 0 && (
              <div className="pin-list-more">
                <button type="button" className="ghost" onClick={handleShowMore}>
                  Show more ({visibleEntries.length} of {sortedEntries.length})
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default PinListView;
