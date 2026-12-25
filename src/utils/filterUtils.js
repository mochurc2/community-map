/**
 * Filter utility functions for matching pins against filter criteria
 */

import {
  normalizeLabel,
  extractGenderAttributes,
  isTransLabel,
} from './genderUtils';
import { matchesPinSearchQuery } from '../components/pinUtils';

const matchesGenderAttributeList = (pinValues, filterValues) => {
  if (!Array.isArray(filterValues) || filterValues.length === 0) return true;

  const pinAttrs = extractGenderAttributes(pinValues);
  const filterAttrs = extractGenderAttributes(filterValues);

  const pinBaseSet = new Set(pinAttrs.bases.map(normalizeLabel));
  const pinExtraSet = new Set(pinAttrs.extras);
  const selBases = filterAttrs.bases.map(normalizeLabel);
  const selExtras = filterAttrs.extras;

  if (filterAttrs.hasTrans && selBases.length === 0 && selExtras.length === 0) {
    return pinAttrs.hasTrans;
  }

  const matchesNonTrans =
    selBases.some((b) => pinBaseSet.has(b)) ||
    selExtras.some((e) => pinExtraSet.has(e));

  if (filterAttrs.hasTrans) {
    return pinAttrs.hasTrans && matchesNonTrans;
  }

  return matchesNonTrans;
};

/**
 * Check if a pin matches the gender filter selection
 */
export const matchesGenderSelection = (pin, filterGenders) => {
  if (!Array.isArray(filterGenders) || filterGenders.length === 0) return true;
  const pinGenders = []
    .concat(Array.isArray(pin.genders) ? pin.genders : pin.genders ? [pin.genders] : [])
    .concat(pin.gender_identity ? [pin.gender_identity] : []);
  return matchesGenderAttributeList(pinGenders, filterGenders);
};

/**
 * Check if a pin matches the seeking filter selection
 */
export const matchesSeekingSelection = (pin, filterSeeking) => {
  if (!Array.isArray(filterSeeking) || filterSeeking.length === 0) return true;
  const pinSeeking = Array.isArray(pin.seeking) ? pin.seeking : pin.seeking ? [pin.seeking] : [];
  return matchesGenderAttributeList(pinSeeking, filterSeeking);
};

/**
 * Check if a pin matches the age range filter
 */
export const matchesAgeRange = (pin, ageRange) => {
  if (!pin.age) return true;
  const [minAge, maxAge] = ageRange;
  const ageNumber = Number(pin.age);
  if (Number.isNaN(ageNumber)) return true;
  return ageNumber >= minAge && ageNumber <= maxAge;
};

/**
 * Check if a pin matches the interest tag filter
 */
export const matchesInterestSelection = (pin, filterInterestTags, isInterestApproved) => {
  if (filterInterestTags.length === 0) return true;
  const approvedNormalized = new Set(
    (pin.interest_tags || [])
      .filter(isInterestApproved)
      .map(normalizeLabel)
      .filter(Boolean)
  );
  return filterInterestTags.some((opt) => approvedNormalized.has(normalizeLabel(opt)));
};

const normalizeContactChannel = (value) => {
  const normalized = normalizeLabel(value);
  if (normalized === 'recon.com') return 'recon';
  return normalized;
};

/**
 * Check if a pin has at least one of the selected public contact methods
 */
export const matchesContactMethodSelection = (pin, filterContacts) => {
  if (!Array.isArray(filterContacts) || filterContacts.length === 0) return true;
  const methods = pin?.contact_methods;
  if (!methods || typeof methods !== 'object') return false;

  const pinChannels = new Set();
  Object.entries(methods).forEach(([channel, value]) => {
    if (channel.startsWith('__')) return;
    if (value === null || value === undefined || String(value).trim() === '') return;
    const key = normalizeContactChannel(channel);
    if (key) pinChannels.add(key);
  });

  return filterContacts.some((opt) => pinChannels.has(normalizeContactChannel(opt)));
};

/**
 * Filter pins based on trait criteria only (excluding free-text searchQuery)
 */
export const filterPinsByTraits = (pins, filters, isInterestApproved) => {
  return pins.filter(
    (pin) =>
      matchesGenderSelection(pin, filters.genders) &&
      matchesSeekingSelection(pin, filters.seeking) &&
      matchesInterestSelection(pin, filters.interest_tags, isInterestApproved) &&
      matchesContactMethodSelection(pin, filters.contact_methods) &&
      matchesAgeRange(pin, filters.ageRange)
  );
};

/**
 * Filter pins based on all filter criteria including optional searchQuery
 */
export const filterPins = (
  pins,
  filters,
  isInterestApproved,
  getApprovedInterestLabel = null
) => {
  const byTraits = filterPinsByTraits(pins, filters, isInterestApproved);
  const query = (filters.searchQuery || '').trim();
  if (query.length < 2) return byTraits;
  return byTraits.filter((pin) =>
    matchesPinSearchQuery(pin, query, { isInterestApproved, getApprovedInterestLabel })
  );
};

/**
 * Compute live faceted pin counts for each filter option, taking all other active
 * filters (and optional free-text searchQuery) into account.
 */
export const computeFacetCounts = (
  pins,
  filters,
  options,
  isInterestApproved,
  getApprovedInterestLabel = null
) => {
  const safePins = Array.isArray(pins) ? pins : [];
  const query = (filters.searchQuery || '').trim();
  const baseByAgeAndQuery = safePins.filter(
    (pin) =>
      matchesAgeRange(pin, filters.ageRange) &&
      (query.length < 2 ||
        matchesPinSearchQuery(pin, query, { isInterestApproved, getApprovedInterestLabel }))
  );

  const baseForGender = baseByAgeAndQuery.filter(
    (pin) =>
      matchesSeekingSelection(pin, filters.seeking) &&
      matchesInterestSelection(pin, filters.interest_tags, isInterestApproved) &&
      matchesContactMethodSelection(pin, filters.contact_methods)
  );

  const baseForSeeking = baseByAgeAndQuery.filter(
    (pin) =>
      matchesGenderSelection(pin, filters.genders) &&
      matchesInterestSelection(pin, filters.interest_tags, isInterestApproved) &&
      matchesContactMethodSelection(pin, filters.contact_methods)
  );

  const baseForInterest = baseByAgeAndQuery.filter(
    (pin) =>
      matchesGenderSelection(pin, filters.genders) &&
      matchesSeekingSelection(pin, filters.seeking) &&
      matchesContactMethodSelection(pin, filters.contact_methods)
  );

  const baseForContact = baseByAgeAndQuery.filter(
    (pin) =>
      matchesGenderSelection(pin, filters.genders) &&
      matchesSeekingSelection(pin, filters.seeking) &&
      matchesInterestSelection(pin, filters.interest_tags, isInterestApproved)
  );

  // Interests: single pass over baseForInterest
  const interestRawCounts = new Map();
  for (const pin of baseForInterest) {
    const seen = new Set();
    const tags = Array.isArray(pin.interest_tags) ? pin.interest_tags : [];
    for (const tag of tags) {
      if (isInterestApproved && !isInterestApproved(tag)) continue;
      const key = normalizeLabel(tag);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      interestRawCounts.set(key, (interestRawCounts.get(key) || 0) + 1);
    }
  }
  const interestCounts = new Map();
  for (const opt of options?.interest_tags || []) {
    interestCounts.set(opt, interestRawCounts.get(normalizeLabel(opt)) || 0);
  }

  // Contact methods: single pass over baseForContact
  const contactRawCounts = new Map();
  for (const pin of baseForContact) {
    const methods = pin?.contact_methods;
    if (!methods || typeof methods !== 'object') continue;
    const seen = new Set();
    for (const [channel, value] of Object.entries(methods)) {
      if (channel.startsWith('__')) continue;
      if (value === null || value === undefined || String(value).trim() === '') continue;
      const key = normalizeContactChannel(channel);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      contactRawCounts.set(key, (contactRawCounts.get(key) || 0) + 1);
    }
  }
  const contactCounts = new Map();
  for (const opt of options?.contact_methods || []) {
    contactCounts.set(opt, contactRawCounts.get(normalizeContactChannel(opt)) || 0);
  }

  // Genders (Trans-aware)
  const genderCounts = new Map();
  const selectedGenderTrans = (filters.genders || []).filter(isTransLabel);
  const selectedGenderBases = (filters.genders || []).filter((g) => !isTransLabel(g));
  for (const opt of options?.genders || []) {
    const testSelection = isTransLabel(opt)
      ? selectedGenderBases.length > 0
        ? [...selectedGenderBases, opt]
        : [opt]
      : selectedGenderTrans.length > 0
        ? [...selectedGenderTrans, opt]
        : [opt];
    let count = 0;
    for (const pin of baseForGender) {
      if (matchesGenderSelection(pin, testSelection)) count += 1;
    }
    genderCounts.set(opt, count);
  }

  // Seeking (Trans-aware)
  const seekingCounts = new Map();
  const selectedSeekingTrans = (filters.seeking || []).filter(isTransLabel);
  const selectedSeekingBases = (filters.seeking || []).filter((g) => !isTransLabel(g));
  for (const opt of options?.seeking || []) {
    const testSelection = isTransLabel(opt)
      ? selectedSeekingBases.length > 0
        ? [...selectedSeekingBases, opt]
        : [opt]
      : selectedSeekingTrans.length > 0
        ? [...selectedSeekingTrans, opt]
        : [opt];
    let count = 0;
    for (const pin of baseForSeeking) {
      if (matchesSeekingSelection(pin, testSelection)) count += 1;
    }
    seekingCounts.set(opt, count);
  }

  return {
    genders: genderCounts,
    seeking: seekingCounts,
    interest_tags: interestCounts,
    contact_methods: contactCounts,
  };
};
