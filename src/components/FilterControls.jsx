import BubbleSelector from "./BubbleSelector";
import { MIN_AGE, MAX_AGE } from "../constants/constants";

/**
 * Shared trait filter controls used in both the Search panel (map mode)
 * and full-screen List Mode.
 */
export function FilterControls({
  filters,
  bubbleOptions,
  orderedInterestOptions = [],
  orderedContactOptions = [],
  ageRangeStyle,
  handleFilterChange,
  handleAgeRangeChange,
  filterFacetCounts = null,
}) {
  return (
    <div className="form-grid compact">
      <BubbleSelector
        label="Gender"
        options={bubbleOptions.gender_identity}
        multiple
        value={filters.genders}
        onChange={(value) => handleFilterChange("genders", value)}
        singleLineWhenCollapsed
        optionCounts={filterFacetCounts?.genders}
      />
      <BubbleSelector
        label="Interested in"
        options={bubbleOptions.seeking}
        multiple
        value={filters.seeking}
        onChange={(value) => handleFilterChange("seeking", value)}
        singleLineWhenCollapsed
        optionCounts={filterFacetCounts?.seeking}
      />
      <div className="label age-filter">
        <div className="label-heading">
          <span>Age range</span>
          <span className="helper-text label-helper">
            {filters.ageRange[0]}–{filters.ageRange[1]}
          </span>
        </div>
        <div className="age-range-slider">
          <div className="age-range-track" style={ageRangeStyle} aria-hidden="true" />
          <input
            type="range"
            aria-label="Minimum age"
            min={MIN_AGE}
            max={MAX_AGE}
            value={filters.ageRange[0]}
            style={filters.ageRange[0] >= MAX_AGE - 5 ? { zIndex: 4 } : undefined}
            onChange={(e) => handleAgeRangeChange(0, e.target.value)}
          />
          <input
            type="range"
            aria-label="Maximum age"
            min={MIN_AGE}
            max={MAX_AGE}
            value={filters.ageRange[1]}
            className="upper-thumb"
            onChange={(e) => handleAgeRangeChange(1, e.target.value)}
          />
        </div>
      </div>
      <BubbleSelector
        label="Interests"
        options={orderedInterestOptions}
        multiple
        value={filters.interest_tags}
        onChange={(value) => handleFilterChange("interest_tags", value)}
        prioritizeSelected
        showHiddenCount
        optionCounts={filterFacetCounts?.interest_tags}
      />
      <BubbleSelector
        label="Contact method"
        options={orderedContactOptions}
        multiple
        value={filters.contact_methods || []}
        onChange={(value) => handleFilterChange("contact_methods", value)}
        prioritizeSelected
        showHiddenCount
        optionCounts={filterFacetCounts?.contact_methods}
      />
    </div>
  );
}

export default FilterControls;
