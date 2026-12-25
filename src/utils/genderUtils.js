/**
 * Gender utility functions for normalizing and categorizing gender labels
 */

export const normalizeLabel = (label) => label?.toString().trim().toLowerCase();

const WOMAN_REGEX = /\b(woman|women|female)\b/i;
const MAN_REGEX = /\b(man|men|male)\b/i;
const NONBINARY_REGEX = /\b(non[\s-]?binary|nb|enby)\b/i;
const TRANS_REGEX = /\btrans\b|^trans[\s-]?/i;

/**
 * Extract canonical base genders, trans modifier, and extra custom labels from
 * a single string or array of strings (supports compound & multi-gender entries
 * like "Trans Man", "Trans Woman", "Non-binary Woman", "Trans Non-binary", etc.).
 */
export const extractGenderAttributes = (rawValues) => {
  const list = Array.isArray(rawValues) ? rawValues : rawValues ? [rawValues] : [];
  const bases = [];
  const baseSeen = new Set();
  const extras = [];
  const extraSeen = new Set();
  let hasTrans = false;

  const addBase = (label) => {
    if (!baseSeen.has(label)) {
      baseSeen.add(label);
      bases.push(label);
    }
  };

  for (const raw of list) {
    const normalized = normalizeLabel(raw);
    if (!normalized) continue;

    let matched = false;

    if (TRANS_REGEX.test(normalized) || normalized === "t" || normalized === "tm" || normalized === "tw") {
      hasTrans = true;
      matched = true;
    }

    if (NONBINARY_REGEX.test(normalized)) {
      addBase("Non-binary");
      matched = true;
    }

    if (WOMAN_REGEX.test(normalized) || normalized === "w" || normalized === "f" || normalized === "tw") {
      addBase("Woman");
      matched = true;
    }

    if (MAN_REGEX.test(normalized) || normalized === "m" || normalized === "tm") {
      addBase("Man");
      matched = true;
    }

    if (!matched && !extraSeen.has(normalized)) {
      extraSeen.add(normalized);
      extras.push(normalized);
    }
  }

  return { bases, hasTrans, extras };
};

export const isBaseGenderLabel = (label) => extractGenderAttributes(label).bases.length > 0;

export const getCanonicalBaseGender = (label) => {
  const { bases } = extractGenderAttributes(label);
  return bases[0] || "";
};

export const isTransLabel = (label) => extractGenderAttributes(label).hasTrans;

/**
 * Sanitize gender selection while preserving multi-gender identities
 * (e.g. ["Non-binary", "Woman"], ["Trans", "Man"], etc.).
 */
export const sanitizeGenderSelection = (next) => {
  const incoming = Array.isArray(next) ? next : [];
  const seen = new Set();
  const uniqueNext = incoming.filter((gender) => {
    const normalized = normalizeLabel(gender);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });

  const { bases, hasTrans } = extractGenderAttributes(uniqueNext);
  const extras = uniqueNext.filter((gender) => {
    const attrs = extractGenderAttributes(gender);
    return attrs.bases.length === 0 && !attrs.hasTrans;
  });

  const sanitized = [...bases];
  if (hasTrans) sanitized.push("Trans");
  sanitized.push(...extras);
  return sanitized;
};
