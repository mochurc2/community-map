import { useState, useMemo } from 'react';
import { normalizeLabel } from '../utils/genderUtils';
import { MIN_AGE, MAX_AGE } from '../constants/constants';

export { MIN_AGE, MAX_AGE };

/**
 * Hook to manage filter state and handlers
 */
export function useFilters() {
  const [filters, setFilters] = useState({
    genders: [],
    seeking: [],
    interest_tags: [],
    contact_methods: [],
    ageRange: [MIN_AGE, MAX_AGE],
    searchQuery: "",
  });

  const activeFilterCount =
    filters.genders.length +
    filters.seeking.length +
    filters.interest_tags.length +
    filters.contact_methods.length +
    (filters.ageRange[0] !== MIN_AGE || filters.ageRange[1] !== MAX_AGE ? 1 : 0) +
    ((filters.searchQuery || "").trim().length >= 2 ? 1 : 0);

  const filtersActive = activeFilterCount > 0;

  const handleFilterChange = (field, value) => {
    setFilters((prev) => ({ ...prev, [field]: value }));
  };

  const addInterestFilter = (interestLabel) => {
    const trimmed = (interestLabel || "").toString().trim();
    if (!trimmed) return;
    const targetKey = normalizeLabel(trimmed);
    setFilters((prev) => {
      if (prev.interest_tags.some((item) => normalizeLabel(item) === targetKey)) {
        return prev;
      }
      return {
        ...prev,
        interest_tags: [...prev.interest_tags, trimmed],
      };
    });
  };

  const removeFilterChip = (type, value) => {
    setFilters((prev) => {
      if (type === "searchQuery") {
        return { ...prev, searchQuery: "" };
      }
      if (type === "ageRange") {
        return { ...prev, ageRange: [MIN_AGE, MAX_AGE] };
      }
      if (Array.isArray(prev[type])) {
        return {
          ...prev,
          [type]: prev[type].filter((item) => item !== value),
        };
      }
      return prev;
    });
  };

  const handleAgeRangeChange = (index, value) => {
    setFilters((prev) => {
      const numericValue = Number(value);
      const nextRange = [...prev.ageRange];
      if (index === 0) {
        nextRange[0] = Math.min(numericValue, nextRange[1]);
      } else {
        nextRange[1] = Math.max(numericValue, nextRange[0]);
      }
      return { ...prev, ageRange: nextRange };
    });
  };

  const clearFilters = () =>
    setFilters({
      genders: [],
      seeking: [],
      interest_tags: [],
      contact_methods: [],
      ageRange: [MIN_AGE, MAX_AGE],
      searchQuery: "",
    });

  const ageRangeStyle = useMemo(() => {
    const [minAge, maxAge] = filters.ageRange;
    const startPercent = ((minAge - MIN_AGE) / (MAX_AGE - MIN_AGE)) * 100;
    const endPercent = ((maxAge - MIN_AGE) / (MAX_AGE - MIN_AGE)) * 100;
    return {
      background: `linear-gradient(to right, var(--color-border-light) ${startPercent}%, var(--color-primary) ${startPercent}%, var(--color-primary) ${endPercent}%, var(--color-border-light) ${endPercent}%)`,
    };
  }, [filters.ageRange]);

  return {
    filters,
    filtersActive,
    activeFilterCount,
    ageRangeStyle,
    handleFilterChange,
    handleAgeRangeChange,
    addInterestFilter,
    removeFilterChip,
    clearFilters,
  };
}

/**
 * Hook to compute ordered options based on popularity
 */
export function useOrderedOptions(bubbleOptions, interestPopularity, contactPopularity) {
  // Order interest options by popularity
  const orderedInterestOptions = useMemo(() => {
    const uniqueOptions = Array.from(new Set(bubbleOptions.interest_tags || []));
    return uniqueOptions.sort((a, b) => {
      const countA = interestPopularity.get(normalizeLabel(a)) || 0;
      const countB = interestPopularity.get(normalizeLabel(b)) || 0;
      if (countA !== countB) return countB - countA;
      return a.localeCompare(b);
    });
  }, [bubbleOptions.interest_tags, interestPopularity]);

  // Order contact options by popularity
  const orderedContactOptions = useMemo(() => {
    const uniqueOptions = Array.from(new Set(bubbleOptions.contact_methods || []));
    return uniqueOptions.sort((a, b) => {
      const countA = contactPopularity.get(normalizeLabel(a)) || 0;
      const countB = contactPopularity.get(normalizeLabel(b)) || 0;
      if (countA !== countB) return countB - countA;
      return a.localeCompare(b);
    });
  }, [bubbleOptions.contact_methods, contactPopularity]);

  return {
    orderedInterestOptions,
    orderedContactOptions,
  };
}

export default useFilters;
