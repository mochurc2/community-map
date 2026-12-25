import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, List, Loader2, MapPin, Search, Tag, X } from "lucide-react";
import { searchPins } from "./pinUtils";
import {
  getCachedPlaces,
  partitionPlaceResults,
  searchPlaces,
} from "../utils/placeSearch";

const SEARCH_DEBOUNCE_MS = 230;
const EXPANDED_PLACE_LIMIT = 10;

/**
 * LocationSearchBar Component
 *
 * Intelligent unified search bar:
 * 1. Places first (Photon autocomplete — cities, towns, states, regions, countries)
 *    with smart expandability so top results appear immediately without crowding
 *    Interests and Pins.
 * 2. Approved Interests second — adds selected interest directly to active filters.
 * 3. Pins third (instant local search) — previews matches, applies text filter,
 *    or jumps straight to List Mode to browse all matches.
 *
 * Also supports places-only mode when `onSelectPin` and `onSelectInterest` are omitted.
 */
export function LocationSearchBar({
  onSelectPlace,
  onSelectPin = null,
  onSelectInterest = null,
  onApplySearchQuery = null,
  onViewMatchingInList = null,
  pins = [],
  interestOptions = [],
  selectedInterests = [],
  isInterestApproved = null,
  getApprovedInterestLabel = null,
  filtersActive = false,
  inlineResults = false,
  rightAction = null,
  placeholder = "Search places, interests, or pins...",
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  const [expandedForQuery, setExpandedForQuery] = useState(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapRef = useRef(null);
  const abortRef = useRef(null);
  const skipNextSearchRef = useRef(false);

  const hasPinSearch = typeof onSelectPin === "function";
  const hasInterestSearch = typeof onSelectInterest === "function";
  const hasUnifiedSearch = hasPinSearch || hasInterestSearch;
  const trimmedQuery = query.trim();
  const placesExpanded = expandedForQuery === trimmedQuery && trimmedQuery.length >= 2;

  const selectedInterestSet = useMemo(() => {
    return new Set(
      (selectedInterests || [])
        .map((item) => (item || "").toString().trim().toLowerCase())
        .filter(Boolean)
    );
  }, [selectedInterests]);

  const matchingInterests = useMemo(() => {
    if (!hasInterestSearch || trimmedQuery.length < 2) return [];
    const lower = trimmedQuery.toLowerCase();
    const startsWithMatches = [];
    const containsMatches = [];

    for (const option of interestOptions || []) {
      const label = (option || "").toString().trim();
      if (!label) continue;
      if (isInterestApproved && !isInterestApproved(label)) continue;
      const key = label.toLowerCase();
      if (key.startsWith(lower)) {
        startsWithMatches.push(label);
      } else if (key.includes(lower)) {
        containsMatches.push(label);
      }
    }

    return [...startsWithMatches, ...containsMatches].slice(0, 5);
  }, [hasInterestSearch, interestOptions, isInterestApproved, trimmedQuery]);

  const pinSearch = useMemo(() => {
    if (!hasPinSearch) return { matches: [], total: 0 };
    return searchPins(pins, query, {
      isInterestApproved,
      getApprovedInterestLabel,
      limit: 6,
    });
  }, [hasPinSearch, pins, query, isInterestApproved, getApprovedInterestLabel]);

  const hasOtherMatches =
    matchingInterests.length > 0 || (hasPinSearch && pinSearch.matches.length > 0);
  const compactPlaceLimit = hasUnifiedSearch ? (hasOtherMatches ? 3 : 4) : 5;

  const { primary: primaryPlaces, overflow: overflowPlaces } = useMemo(
    () =>
      partitionPlaceResults(results, {
        compactLimit: compactPlaceLimit,
        expandedLimit: EXPANDED_PLACE_LIMIT,
      }),
    [compactPlaceLimit, results]
  );

  const visiblePlaces = useMemo(
    () => (placesExpanded ? [...primaryPlaces, ...overflowPlaces] : primaryPlaces),
    [overflowPlaces, placesExpanded, primaryPlaces]
  );

  const selectableItems = useMemo(() => {
    const items = [];
    if (!error) {
      for (const place of visiblePlaces) {
        items.push({ kind: "place", value: place });
      }
    }
    if (hasUnifiedSearch) {
      for (const interest of matchingInterests) {
        items.push({ kind: "interest", value: interest });
      }
      if (hasPinSearch) {
        for (const match of pinSearch.matches) {
          items.push({ kind: "pin", value: match.pin });
        }
      }
    }
    return items;
  }, [error, hasPinSearch, hasUnifiedSearch, matchingInterests, pinSearch.matches, visiblePlaces]);

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (trimmedQuery.length < 2) {
      abortRef.current?.abort();
      return undefined;
    }

    if (skipNextSearchRef.current) {
      skipNextSearchRef.current = false;
      return undefined;
    }

    // Instant cache hit was already applied in handleChange; no network call needed
    if (getCachedPlaces(trimmedQuery)) {
      return undefined;
    }

    const timerId = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);

      searchPlaces(trimmedQuery, controller.signal)
        .then((items) => {
          if (controller.signal.aborted) return;
          setResults(items);
          setLoading(false);
          setOpen(true);
        })
        .catch((err) => {
          if (err?.name === "AbortError" || controller.signal.aborted) return;
          setResults([]);
          setError("Place search unavailable right now.");
          setLoading(false);
          setOpen(true);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timerId);
    };
  }, [trimmedQuery]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    []
  );

  const resetSearchState = () => {
    abortRef.current?.abort();
    setQuery("");
    setResults([]);
    setError(null);
    setLoading(false);
    setOpen(false);
    setExpandedForQuery(null);
    setActiveIndex(-1);
  };

  const handleChange = (event) => {
    const value = event.target.value;
    const nextTrimmed = value.trim();
    setQuery(value);
    setActiveIndex(-1);

    if (nextTrimmed.length < 2) {
      abortRef.current?.abort();
      setResults([]);
      setError(null);
      setLoading(false);
      setOpen(false);
      setExpandedForQuery(null);
      return;
    }

    setOpen(true);
    const cached = getCachedPlaces(nextTrimmed);
    if (cached) {
      abortRef.current?.abort();
      setResults(cached);
      setError(null);
      setLoading(false);
    }
  };

  const handlePickPlace = (place) => {
    if (hasUnifiedSearch) {
      resetSearchState();
    } else {
      skipNextSearchRef.current = true;
      setQuery(place.label);
      setOpen(false);
      setResults([]);
      setError(null);
      setExpandedForQuery(null);
      setActiveIndex(-1);
    }
    onSelectPlace?.(place);
  };

  const handlePickInterest = (interest) => {
    resetSearchState();
    onSelectInterest?.(interest);
  };

  const handlePickPin = (pin) => {
    setOpen(false);
    setActiveIndex(-1);
    onSelectPin?.(pin);
  };

  const handleKeyDown = (event) => {
    if (!open || trimmedQuery.length < 2) return;

    if (event.key === "ArrowDown" && selectableItems.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % selectableItems.length);
      return;
    }

    if (event.key === "ArrowUp" && selectableItems.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? selectableItems.length - 1 : prev - 1));
      return;
    }

    if (event.key === "Enter") {
      const highlighted = activeIndex >= 0 ? selectableItems[activeIndex] : null;
      if (highlighted) {
        event.preventDefault();
        if (highlighted.kind === "place") {
          handlePickPlace(highlighted.value);
        } else if (highlighted.kind === "interest") {
          handlePickInterest(highlighted.value);
        } else if (highlighted.kind === "pin") {
          handlePickPin(highlighted.value);
        }
        return;
      }

      if (!hasUnifiedSearch && visiblePlaces.length > 0) {
        event.preventDefault();
        handlePickPlace(visiblePlaces[0]);
        return;
      }

      if (hasUnifiedSearch && onApplySearchQuery) {
        event.preventDefault();
        onApplySearchQuery(trimmedQuery);
        resetSearchState();
      }
    }
  };

  const handleApplyQuery = () => {
    const q = trimmedQuery;
    resetSearchState();
    onApplySearchQuery?.(q);
  };

  const handleViewAllInList = () => {
    const q = trimmedQuery;
    resetSearchState();
    onViewMatchingInList?.(q);
  };

  const toggleExpandPlaces = () => {
    setExpandedForQuery((prev) => (prev === trimmedQuery ? null : trimmedQuery));
    setActiveIndex(-1);
  };

  const showResults =
    open &&
    trimmedQuery.length >= 2 &&
    (hasUnifiedSearch || results.length > 0 || error || !loading);

  const placeOffset = 0;
  const interestOffset = !error ? visiblePlaces.length : 0;
  const pinOffset = interestOffset + (hasUnifiedSearch ? matchingInterests.length : 0);

  const renderPlaceItem = (item, idx) => {
    const flatIdx = placeOffset + idx;
    const isHighlighted = activeIndex === flatIdx;
    return (
      <button
        key={item.id}
        type="button"
        role="option"
        aria-selected={isHighlighted}
        className={`location-search-item location-search-place-item${isHighlighted ? " is-highlighted" : ""}`}
        onClick={() => handlePickPlace(item)}
      >
        <MapPin size={15} className="location-search-item-icon" aria-hidden="true" />
        <span className="location-search-item-text">
          <span className="location-search-item-label">{item.label}</span>
          {item.sublabel && <span className="location-search-item-sub">{item.sublabel}</span>}
        </span>
        {item.placeTypeLabel && (
          <span className="location-search-place-type">{item.placeTypeLabel}</span>
        )}
      </button>
    );
  };

  const renderExpandPlacesToggle = () => {
    if (error || overflowPlaces.length === 0) return null;
    return (
      <button
        type="button"
        className="location-search-expand-btn"
        aria-expanded={placesExpanded}
        onClick={toggleExpandPlaces}
      >
        {placesExpanded ? (
          <>
            <ChevronUp size={14} aria-hidden="true" />
            <span>Show fewer places</span>
          </>
        ) : (
          <>
            <ChevronDown size={14} aria-hidden="true" />
            <span>
              Show {overflowPlaces.length} more {overflowPlaces.length === 1 ? "place" : "places"}
            </span>
          </>
        )}
      </button>
    );
  };

  return (
    <div className="location-search-wrap" ref={wrapRef}>
      <div className="location-search-top-row">
        <div className="location-search-box">
          <Search size={16} className="location-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="location-search-input"
            value={query}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              if (trimmedQuery.length >= 2) setOpen(true);
            }}
            placeholder={placeholder}
            aria-label={
              hasUnifiedSearch ? "Search places, interests, or pins" : "Search for a city or place"
            }
            autoComplete="off"
            enterKeyHint="search"
          />
          {loading ? (
            <Loader2
              size={16}
              className="location-search-spinner is-spinning"
              aria-hidden="true"
            />
          ) : (
            query && (
              <button
                type="button"
                className="location-search-clear"
                aria-label="Clear search"
                onClick={resetSearchState}
              >
                <X size={15} />
              </button>
            )
          )}
        </div>
        {rightAction}
      </div>

      {showResults && (
        <div
          className={`location-search-results${inlineResults ? " is-inline" : ""}`}
          role="listbox"
          aria-label="Search results"
        >
          {hasUnifiedSearch ? (
            <>
              {/* 1. Places first */}
              {(loading || visiblePlaces.length > 0 || error) && (
                <div
                  className={`location-search-group${loading && visiblePlaces.length > 0 ? " is-updating" : ""}`}
                >
                  <div className="location-search-section-title">Places</div>
                  {loading && visiblePlaces.length === 0 && (
                    <div className="location-search-empty">Searching places…</div>
                  )}
                  {error && <div className="location-search-empty">{error}</div>}
                  {!error && visiblePlaces.map(renderPlaceItem)}
                  {renderExpandPlacesToggle()}
                </div>
              )}

              {/* 2. Interests second */}
              {matchingInterests.length > 0 && (
                <div className="location-search-group">
                  <div className="location-search-section-title">Interests</div>
                  {matchingInterests.map((interest, idx) => {
                    const isActive = selectedInterestSet.has(interest.toLowerCase());
                    const isHighlighted = activeIndex === interestOffset + idx;
                    return (
                      <button
                        key={interest}
                        type="button"
                        role="option"
                        aria-selected={isHighlighted || isActive}
                        className={`location-search-item location-search-interest-item${isHighlighted ? " is-highlighted" : ""}`}
                        onClick={() => handlePickInterest(interest)}
                      >
                        <Tag size={14} className="location-search-item-icon" aria-hidden="true" />
                        <span className="location-search-item-text">
                          <span className="location-search-item-label">{interest}</span>
                        </span>
                        <span
                          className={`location-search-interest-badge${isActive ? " is-active" : ""}`}
                        >
                          {isActive ? "Active" : "+ Filter"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 3. Pins third */}
              {hasPinSearch && pinSearch.matches.length > 0 && (
                <div className="location-search-group">
                  <div className="location-search-section-title">
                    Pins ({pinSearch.total})
                    {filtersActive ? " · Filtered" : ""}
                  </div>
                  {pinSearch.matches.map((match, idx) => {
                    const meta = [match.age, match.genderAbbr].filter(Boolean).join(" · ");
                    const sub = [match.locationText, match.matchHint].filter(Boolean).join(" • ");
                    const isHighlighted = activeIndex === pinOffset + idx;
                    return (
                      <button
                        key={match.pin.id ?? match.nickname}
                        type="button"
                        role="option"
                        aria-selected={isHighlighted}
                        className={`location-search-item${isHighlighted ? " is-highlighted" : ""}`}
                        onClick={() => handlePickPin(match.pin)}
                      >
                        <span className="location-search-pin-emoji" aria-hidden="true">
                          {match.pin.icon || "📍"}
                        </span>
                        <span className="location-search-item-text">
                          <span className="location-search-item-head">
                            <span className="location-search-item-label">{match.nickname}</span>
                            {meta && <span className="location-search-item-meta">{meta}</span>}
                          </span>
                          {sub && <span className="location-search-item-sub">{sub}</span>}
                        </span>
                      </button>
                    );
                  })}

                  {(onApplySearchQuery || onViewMatchingInList) && (
                    <div className="location-search-actions">
                      {onApplySearchQuery && (
                        <button
                          type="button"
                          className="tiny-button subtle"
                          onClick={handleApplyQuery}
                        >
                          Filter by “{trimmedQuery}”
                        </button>
                      )}
                      {onViewMatchingInList && (
                        <button
                          type="button"
                          className="tiny-button"
                          onClick={handleViewAllInList}
                        >
                          <List size={14} aria-hidden="true" />
                          <span>View all {pinSearch.total} in list</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {!loading &&
                !error &&
                visiblePlaces.length === 0 &&
                matchingInterests.length === 0 &&
                pinSearch.matches.length === 0 && (
                  <div className="location-search-empty">
                    No matching places, interests, or pins.
                  </div>
                )}
            </>
          ) : (
            <div
              className={`location-search-group${loading && visiblePlaces.length > 0 ? " is-updating" : ""}`}
            >
              {error && <div className="location-search-empty">{error}</div>}
              {!error && !loading && visiblePlaces.length === 0 && (
                <div className="location-search-empty">No matching places found.</div>
              )}
              {!error && visiblePlaces.map(renderPlaceItem)}
              {renderExpandPlacesToggle()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default LocationSearchBar;
