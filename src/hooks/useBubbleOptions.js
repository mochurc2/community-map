import { useState, useEffect, useCallback } from 'react';
import {
  ensurePendingBubbleOption,
  fetchBubbleOptions,
  getDefaultApprovedLabelMap,
  getDefaultBubbleOptions,
  getDefaultStatusMap,
} from '../components/bubbleOptions';

/**
 * Hook to manage bubble options (gender, seeking, interests, contact methods)
 * and their approval status
 */
export function useBubbleOptions({ enabled = true } = {}) {
  const [bubbleOptions, setBubbleOptions] = useState(getDefaultBubbleOptions);
  const [bubbleStatusMap, setBubbleStatusMap] = useState(() => {
    const base = getDefaultStatusMap();
    return enabled ? { ...base, interest_tags: {} } : base;
  });
  const [approvedLabelMap, setApprovedLabelMap] = useState(() => {
    const base = getDefaultApprovedLabelMap();
    return enabled ? { ...base, interest_tags: {} } : base;
  });
  const [customInterestOptions, setCustomInterestOptions] = useState([]);

  useEffect(() => {
    if (!enabled) return undefined;

    let isCancelled = false;

    fetchBubbleOptions()
      .then(({ options, statusMap, approvedLabelMap: nextLabelMap }) => {
        if (isCancelled) return;
        setBubbleOptions(options);
        setBubbleStatusMap(statusMap);
        setApprovedLabelMap(nextLabelMap);
      })
      .catch(() => {
        if (isCancelled) return;
        setBubbleOptions(getDefaultBubbleOptions());
        setBubbleStatusMap(getDefaultStatusMap());
        setApprovedLabelMap(getDefaultApprovedLabelMap());
      });

    return () => {
      isCancelled = true;
    };
  }, [enabled]);

  const isInterestApproved = useCallback(
    (label) => {
      const normalized = label?.toString?.().trim().toLowerCase() || "";
      if (!normalized) return false;
      return bubbleStatusMap.interest_tags?.[normalized] === "approved";
    },
    [bubbleStatusMap.interest_tags]
  );

  const getApprovedInterestLabel = useCallback(
    (label) => {
      const normalized = label?.toString?.().trim().toLowerCase() || "";
      if (!normalized) return null;
      if (bubbleStatusMap.interest_tags?.[normalized] !== "approved") return null;
      return approvedLabelMap.interest_tags?.[normalized] || label.toString().trim();
    },
    [approvedLabelMap.interest_tags, bubbleStatusMap.interest_tags]
  );

  const handleCustomOption = useCallback(async (field, option) => {
    const normalized = option.trim();
    if (!normalized) return;

    if (field === "interest_tags") {
      setCustomInterestOptions((prev) => {
        const exists = prev.some((label) => label.toLowerCase() === normalized.toLowerCase());
        return exists ? prev : [...prev, normalized];
      });

      // Only mark pending locally if not already approved in bubble_options
      setBubbleStatusMap((prev) => {
        const key = normalized.toLowerCase();
        if (prev.interest_tags?.[key] === "approved") return prev;
        return {
          ...prev,
          interest_tags: { ...prev.interest_tags, [key]: "pending" },
        };
      });

      try {
        await ensurePendingBubbleOption(field, normalized);
      } catch (err) {
        console.error("Error saving pending bubble", err);
      }

      return;
    }

    setBubbleOptions((prev) => {
      const current = prev[field] || [];
      if (current.includes(normalized)) return prev;
      return { ...prev, [field]: [...current, normalized] };
    });
  }, []);

  return {
    bubbleOptions,
    bubbleStatusMap,
    customInterestOptions,
    isInterestApproved,
    getApprovedInterestLabel,
    handleCustomOption,
  };
}

export default useBubbleOptions;
