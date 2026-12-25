import { MIN_AGE, MAX_AGE } from "../constants/constants";

/**
 * ActiveFilterChips Component
 *
 * Displays active search/filter pills styled identically to `.bubble` / `.bubble.selected`
 * everywhere they appear. Tapping a pill removes that filter (no `×` icon), and
 * `Clear all` only appears when 3 or more filters are active.
 */
export function ActiveFilterChips({
  filters,
  onRemoveChip,
  onClearAll,
  matchCount = null,
  totalCount = null,
  floating = false,
}) {
  if (!filters) return null;

  const chips = [];
  const query = (filters.searchQuery || "").trim();
  if (query.length >= 2) {
    chips.push({
      key: "searchQuery",
      type: "searchQuery",
      value: query,
      label: `Search: "${query}"`,
    });
  }

  (filters.genders || []).forEach((value) => {
    chips.push({ key: `gender-${value}`, type: "genders", value, label: value });
  });

  (filters.seeking || []).forEach((value) => {
    chips.push({
      key: `seeking-${value}`,
      type: "seeking",
      value,
      label: `Seeking: ${value}`,
    });
  });

  if (
    Array.isArray(filters.ageRange) &&
    (filters.ageRange[0] !== MIN_AGE || filters.ageRange[1] !== MAX_AGE)
  ) {
    chips.push({
      key: "ageRange",
      type: "ageRange",
      value: null,
      label: `Age ${filters.ageRange[0]}–${filters.ageRange[1]}`,
    });
  }

  (filters.interest_tags || []).forEach((value) => {
    chips.push({ key: `interest-${value}`, type: "interest_tags", value, label: value });
  });

  (filters.contact_methods || []).forEach((value) => {
    chips.push({ key: `contact-${value}`, type: "contact_methods", value, label: value });
  });

  if (chips.length === 0) return null;

  const showClearAll = chips.length >= 3;

  return (
    <div className={`active-filters-bar${floating ? " is-floating" : ""}`}>
      {matchCount !== null && totalCount !== null && (
        <span className={floating ? "bubble static floating-count-pill" : "active-filters-count"}>
          {matchCount} of {totalCount} pins
        </span>
      )}
      {chips.map((chip) => (
        <button
          key={chip.key}
          type="button"
          className={`bubble selected active-filter-chip${floating ? " is-floating-pill" : ""}`}
          onClick={() => onRemoveChip?.(chip.type, chip.value)}
          aria-label={`Remove filter ${chip.label}`}
          title="Tap to remove"
        >
          {chip.label}
        </button>
      ))}
      {showClearAll && (
        <button
          type="button"
          className={
            floating
              ? "bubble floating-clear-pill"
              : "bubble ghost active-filters-clear-chip"
          }
          onClick={onClearAll}
        >
          Clear all
        </button>
      )}
    </div>
  );
}

export default ActiveFilterChips;
