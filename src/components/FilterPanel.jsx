import { useState } from 'react';
import { List, SlidersHorizontal, X } from 'lucide-react';
import FilterControls from './FilterControls';
import LocationSearchBar from './LocationSearchBar';
import ActiveFilterChips from './ActiveFilterChips';
import { useFilterContext, useAppContext } from '../context';
import { MIN_AGE, MAX_AGE } from '../constants/constants';

/**
 * FilterPanel ("Search") Component
 *
 * Unified panel with the search bar at the top inline with the close button,
 * left-justified View as list / Filters / Reset filters actions, pin count below,
 * and collapsible trait filters.
 */
export function FilterPanel() {
  const [showFilters, setShowFilters] = useState(false);

  const {
    filters,
    filtersActive,
    activeFilterCount = 0,
    ageRangeStyle,
    handleFilterChange,
    handleAgeRangeChange,
    addInterestFilter,
    removeFilterChip,
    clearFilters,
    orderedInterestOptions,
    orderedContactOptions = [],
    filterFacetCounts = null,
    searchablePins = [],
    filteredPinsCount = 0,
    totalPinsCount = 0,
    isInterestApproved = null,
    getApprovedInterestLabel = null,
    onSelectPin = null,
    onSelectPlace = null,
    onApplySearchQuery = null,
    onOpenListMode = null,
    onViewMatchingInList = null,
  } = useFilterContext();

  const { bubbleOptions, closePanel } = useAppContext();

  const hasTraitFilters =
    filters.genders.length > 0 ||
    filters.seeking.length > 0 ||
    filters.interest_tags.length > 0 ||
    (filters.contact_methods || []).length > 0 ||
    filters.ageRange[0] !== MIN_AGE ||
    filters.ageRange[1] !== MAX_AGE;

  return (
    <>
      <div className="search-panel-header">
        <LocationSearchBar
          inlineResults
          pins={searchablePins}
          interestOptions={orderedInterestOptions}
          selectedInterests={filters.interest_tags}
          filtersActive={hasTraitFilters}
          isInterestApproved={isInterestApproved}
          getApprovedInterestLabel={getApprovedInterestLabel}
          onSelectPin={onSelectPin}
          onSelectPlace={onSelectPlace}
          onSelectInterest={addInterestFilter}
          onApplySearchQuery={onApplySearchQuery}
          onViewMatchingInList={onViewMatchingInList}
          placeholder="Search places, interests, or pins..."
          rightAction={
            <button
              type="button"
              className="close-button"
              aria-label="Close"
              onClick={closePanel}
            >
              <X size={24} />
            </button>
          }
        />

        <div className="search-action-row">
          <span className="muted text-sm search-inline-count">
            {filtersActive
              ? `${filteredPinsCount} of ${totalPinsCount} pins`
              : `${totalPinsCount} pins`}
          </span>
          {onOpenListMode && (
            <button
              type="button"
              className="tiny-button search-action-btn"
              onClick={onOpenListMode}
            >
              <List size={15} aria-hidden="true" />
              <span>View as list</span>
            </button>
          )}
          <div
            className={`filter-split-btn ${
              filtersActive ? "has-active-filters" : showFilters ? "is-open" : ""
            }`}
          >
            <button
              type="button"
              className="filter-split-main"
              aria-expanded={showFilters}
              onClick={() => setShowFilters((prev) => !prev)}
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

        {!showFilters && (
          <ActiveFilterChips
            filters={filters}
            onRemoveChip={removeFilterChip}
            onClearAll={clearFilters}
          />
        )}
      </div>

      {showFilters && (
        <div className="panel-body search-filters-body">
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
      )}
    </>
  );
}

export default FilterPanel;
