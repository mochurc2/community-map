import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '../supabaseClient';
import { filterPins, filterPinsByTraits } from '../utils/filterUtils';
import { normalizeLabel } from '../utils/genderUtils';

/**
 * Hook to manage pin data fetching and filtering
 */
export function usePins(
  filters,
  isInterestApproved,
  enabled = true,
  getApprovedInterestLabel = null
) {
  const [pins, setPins] = useState([]);
  const [pinsError, setPinsError] = useState(null);
  const [loadingPins, setLoadingPins] = useState(true);
  const [pendingPinsCount, setPendingPinsCount] = useState(null);
  const [pendingPinsLoading, setPendingPinsLoading] = useState(true);
  const [pendingPinsError, setPendingPinsError] = useState(null);
  const [pendingPins, setPendingPins] = useState([]);

  const refreshPendingPins = useCallback(async () => {
    if (!enabled || !supabase) return;
    setPendingPinsLoading(true);
    setPendingPinsError(null);
    try {
      const { data, error } = await supabase
        .from("pending_pin_locations")
        .select("pin_id, lat, lng");
      if (error) {
        throw error;
      }
      const sanitized = (data || [])
        .filter((pin) => typeof pin.lat === "number" && typeof pin.lng === "number")
        .map((pin) => ({
          id: pin.pin_id,
          lat: pin.lat,
          lng: pin.lng,
        }));
      setPendingPins(sanitized);
      setPendingPinsCount(sanitized.length);
    } catch (err) {
      console.error(err);
      setPendingPins([]);
      setPendingPinsError("Unable to load pending pins right now.");
    } finally {
      setPendingPinsLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;

    async function fetchPins() {
      let localDummyPins = [];
      if (import.meta.env.DEV) {
        try {
          const res = await fetch("/dev-dummy-pins.json");
          if (res.ok) {
            localDummyPins = await res.json();
          }
        } catch (err) {
          console.warn("[usePins] Failed to load local dummy pins:", err);
        }
      }

      if (cancelled) return;

      if (!supabase) {
        if (import.meta.env.DEV) {
          setPins(localDummyPins);
        }
        setLoadingPins(false);
        return;
      }

      setLoadingPins(true);
      const nowIso = new Date().toISOString();
      const { data, error } = await supabase
        .from("pins")
        .select(
          [
            "id",
            "lat",
            "lng",
            "city",
            "state_province",
            "country",
            "country_code",
            "icon",
            "nickname",
            "age",
            "genders",
            "gender_identity",
            "seeking",
            "interest_tags",
            "note",
            "contact_methods",
            "expires_at",
            "never_delete",
            "approved_at",
          ].join(", ")
        )
        .eq("status", "approved")
        .or(`never_delete.eq.true,expires_at.is.null,expires_at.gt.${nowIso}`);

      if (cancelled) return;

      if (error) {
        console.error(error);
        if (import.meta.env.DEV) {
          console.info("[usePins] Loading mock pins for local development");
          setPins(localDummyPins);
          setPinsError(null);
        } else {
          setPinsError("Unable to load pins right now. Please refresh and try again.");
        }
      } else {
        const fetchedPins = data || [];
        if (import.meta.env.DEV) {
          setPins([...fetchedPins, ...localDummyPins]);
        } else {
          setPins(fetchedPins);
        }
      }
      setLoadingPins(false);
    }

    fetchPins();
    refreshPendingPins();

    return () => {
      cancelled = true;
    };
  }, [enabled, refreshPendingPins]);

  const traitFilteredPins = useMemo(() => {
    return filterPinsByTraits(pins, filters, isInterestApproved);
  }, [filters, isInterestApproved, pins]);

  const filteredPins = useMemo(() => {
    return filterPins(pins, filters, isInterestApproved, getApprovedInterestLabel);
  }, [filters, getApprovedInterestLabel, isInterestApproved, pins]);

  const approvedPinsCount = pins.length;

  const pendingPinsLabel = pendingPinsLoading
    ? "Loading pending pins..."
    : pendingPinsError
      ? "Pending count unavailable"
      : `${typeof pendingPinsCount === "number" ? pendingPinsCount : 0} Pins pending!`;

  // Calculate interest popularity for sorting (approved tags only)
  const interestPopularity = useMemo(() => {
    const counts = new Map();
    pins.forEach((pin) => {
      (pin.interest_tags || []).forEach((tag) => {
        if (isInterestApproved && !isInterestApproved(tag)) return;
        const normalized = normalizeLabel(tag);
        if (!normalized) return;
        counts.set(normalized, (counts.get(normalized) || 0) + 1);
      });
    });
    return counts;
  }, [isInterestApproved, pins]);

  // Calculate contact method popularity for sorting
  const contactPopularity = useMemo(() => {
    const counts = new Map();
    pins.forEach((pin) => {
      Object.entries(pin.contact_methods || {}).forEach(([channel, value]) => {
        if (!value || channel.startsWith("__")) return;
        const normalized = normalizeLabel(channel);
        if (!normalized) return;
        counts.set(normalized, (counts.get(normalized) || 0) + 1);
      });
    });
    return counts;
  }, [pins]);

  return {
    pins,
    traitFilteredPins,
    filteredPins,
    pendingPins,
    loadingPins,
    pinsError,
    pendingPinsLoading,
    pendingPinsError,
    pendingPinsCount,
    approvedPinsCount,
    pendingPinsLabel,
    interestPopularity,
    contactPopularity,
    refreshPendingPins,
  };
}

export default usePins;
