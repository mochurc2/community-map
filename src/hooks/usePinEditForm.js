import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "../supabaseClient";
import { randomizeLocation, reverseGeocode, validateContactValue } from "../components/pinUtils";
import {
  normalizeLabel,
  getCanonicalBaseGender,
  isBaseGenderLabel,
  isTransLabel,
  sanitizeGenderSelection,
} from "../utils/genderUtils";
import { EMOJI_REGEX, MIN_AGE, MAX_AGE, SKIN_TONE_GROUPS } from "../constants/constants";

const getBaseEmoji = (emoji) => {
  if (!emoji) return "";
  return (
    Object.entries(SKIN_TONE_GROUPS).find(([, variants]) => variants.includes(emoji))?.[0] ||
    emoji
  );
};

const SAVE_PENDING_MESSAGE = "Your edits have been saved. Your pin is now pending review.";
const SAVE_LIVE_MESSAGE = "Your changes have been saved and are live on the map!";
const LINK_ERROR_MESSAGE = "Error: your pin has been deleted or there is a problem with your link.";

const normalizeStringList = (arr) =>
  Array.from(
    new Set(
      (Array.isArray(arr) ? arr : [])
        .map((val) => (val ?? "").toString().trim().toLowerCase())
        .filter(Boolean)
    )
  ).sort();

const normalizeContactObject = (obj) => {
  const entries = Object.entries(obj || {})
    .filter(([k, v]) => !k.startsWith("__") && v !== null && v !== undefined && String(v).trim() !== "")
    .map(([k, v]) => [k, String(v).trim()])
    .sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
};

const emptyLocation = null;

const buildInitialState = () => ({
  icon: "",
  nickname: "",
  age: "",
  admin_email: "",
  genders: [],
  seeking: [],
  interest_tags: [],
  note: "",
  contact_methods: {},
  contact_channels: [],
  city: "",
  state_province: "",
  country: "",
  country_code: "",
  expires_at: "",
  never_delete: false,
});

const toDateInput = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
};

export function usePinEditForm({ pinId, token, bubbleOptions, customInterestOptions, interestPopularity }) {
  const [form, setForm] = useState(buildInitialState);
  const [initialPin, setInitialPin] = useState(null);
  const [selectedLocation, setSelectedLocation] = useState(emptyLocation);
  const [locationDirty, setLocationDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [hasCompleted, setHasCompleted] = useState(false);
  const [completionMessage, setCompletionMessage] = useState(null);
  const [fatalError, setFatalError] = useState(null);
  const [hasAdminEmail, setHasAdminEmail] = useState(false);
  const [initialAdminEmail, setInitialAdminEmail] = useState("");
  const [contactErrors, setContactErrors] = useState({});
  const geocodeAbortRef = useRef(null);

  useEffect(() => () => {
    geocodeAbortRef.current?.abort();
  }, []);

  const contactOptionList = useMemo(
    () => bubbleOptions?.contact_methods || [],
    [bubbleOptions?.contact_methods]
  );

  const loadPin = useCallback(async () => {
    if (!pinId || !token) {
      setError(LINK_ERROR_MESSAGE);
      setFatalError(LINK_ERROR_MESSAGE);
      setLoading(false);
      return;
    }
    if (!supabase) {
      setError("Service is not configured. Please try again later.");
      setFatalError("Service is not configured. Please try again later.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setFatalError(null);
    try {
      const { data, error: rpcError } = await supabase.rpc("get_pin_edit_state", {
        p_pin_id: pinId,
        p_secret_token: token,
      });
      if (rpcError) throw rpcError;
      if (!data?.pin) {
        setFatalError(LINK_ERROR_MESSAGE);
        setError(LINK_ERROR_MESSAGE);
        setLoading(false);
        return;
      }

      const pin = data.pin;
      const adminEmailValue = data.admin_email || "";
      const sanitizedMethods = Object.fromEntries(
        Object.entries(pin.contact_methods || {}).filter(([key]) => !key.startsWith("__"))
      );
      const channels = Object.keys(sanitizedMethods).filter(
        (key) => sanitizedMethods[key] !== undefined && sanitizedMethods[key] !== null && sanitizedMethods[key] !== ""
      );
      setInitialPin({ ...pin, contact_methods: sanitizedMethods });
      setHasAdminEmail(Boolean(data.has_admin_email));
      setInitialAdminEmail(adminEmailValue);
      setForm({
        icon: pin.icon || "",
        nickname: pin.nickname || "",
        age: pin.age ? String(pin.age) : "",
        admin_email: adminEmailValue,
        genders: Array.isArray(pin.genders) ? pin.genders : [],
        seeking: Array.isArray(pin.seeking) ? pin.seeking : [],
        interest_tags: Array.isArray(pin.interest_tags) ? pin.interest_tags : [],
        note: pin.note || "",
        contact_methods: sanitizedMethods,
        contact_channels: channels,
        city: pin.city || "",
        state_province: pin.state_province || "",
        country: pin.country || "",
        country_code: pin.country_code || "",
        expires_at: toDateInput(pin.expires_at),
        never_delete: Boolean(pin.never_delete),
      });
      setContactErrors({});
      setSelectedLocation(
        typeof pin.lat === "number" && typeof pin.lng === "number"
          ? { lat: pin.lat, lng: pin.lng }
          : emptyLocation
      );
      setLocationDirty(false);
      setFatalError(null);
    } catch (err) {
      console.error(err);
      setFatalError(LINK_ERROR_MESSAGE);
      setError(LINK_ERROR_MESSAGE);
    } finally {
      setLoading(false);
    }
  }, [pinId, token]);

  useEffect(() => {
    loadPin();
  }, [loadPin]);

  useEffect(() => {
    setHasCompleted(false);
    setCompletionMessage(null);
    setFatalError(null);
  }, [pinId, token]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setForm((prev) => ({ ...prev, [name]: type === "checkbox" ? checked : value }));
    setError(null);
    setSuccess(null);
  };

  const handleContactChannels = (channels) => {
    setForm((prev) => {
      const nextMethods = { ...prev.contact_methods };
      Object.keys(nextMethods).forEach((key) => {
        if (!channels.includes(key)) delete nextMethods[key];
      });
      channels.forEach((channel) => {
        if (!nextMethods[channel]) nextMethods[channel] = "";
      });
      return { ...prev, contact_channels: channels, contact_methods: nextMethods };
    });
    setContactErrors((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((key) => {
        if (!channels.includes(key)) delete next[key];
      });
      return next;
    });
    setError(null);
    setSuccess(null);
  };

  const handleContactInput = (channel, value) => {
    setForm((prev) => ({
      ...prev,
      contact_methods: { ...prev.contact_methods, [channel]: value },
    }));
    const validation = value.trim() ? validateContactValue(channel, value) : { valid: true };
    setContactErrors((prev) => {
      const next = { ...prev };
      if (validation.valid) {
        delete next[channel];
      } else {
        next[channel] = validation.message;
      }
      return next;
    });
    setError(null);
    setSuccess(null);
  };

  const handleGenderChange = (next) => {
    setForm((prev) => ({
      ...prev,
      genders: sanitizeGenderSelection(next),
    }));
    setError(null);
    setSuccess(null);
  };

  const handleEmojiSelect = (emoji) => {
    setForm((prev) => ({ ...prev, icon: emoji }));
    setError(null);
    setSuccess(null);
  };

  const autofillLocation = useCallback(async (lat, lng) => {
    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    try {
      const result = await reverseGeocode(lat, lng, controller.signal);
      if (!result || controller.signal.aborted) return;

      setForm((prev) => ({
        ...prev,
        city: result.city || prev.city,
        state_province: result.stateProvince || prev.state_province,
        country: result.country || prev.country,
        country_code: result.countryCode || prev.country_code,
      }));
    } catch (err) {
      if (err?.name === "AbortError") return;
      console.error("Error reverse geocoding", err);
    }
  }, []);

  const setLocationFromMap = useCallback(
    (lat, lng) => {
      setSelectedLocation({ lat, lng });
      setLocationDirty(true);
      setError(null);
      setSuccess(null);
      autofillLocation(lat, lng);
    },
    [autofillLocation]
  );

  const locationLabel = selectedLocation
    ? `${selectedLocation.lat.toFixed(4)}, ${selectedLocation.lng.toFixed(4)}`
    : "None yet";

  const locationDetails = selectedLocation
    ? `${form.city || "Unknown city"}${form.state_province ? `, ${form.state_province}` : ""}${
        form.country || form.country_code ? `, ${form.country || form.country_code}` : ""
      }`
    : "Tap the map to pick a spot and fill in the details.";

  const buildPatch = (validatedContacts = null, adminEmailNormalized = null, adminEmailChanged = false) => {
    if (!initialPin) return {};
    const patch = {};

    const numAge = form.age ? Number(form.age) : null;
    const ageValid = !form.age || (!Number.isNaN(numAge) && numAge >= MIN_AGE && numAge <= MAX_AGE);
    if (!ageValid) {
      throw new Error(`Age must be a number between ${MIN_AGE} and ${MAX_AGE}.`);
    }

    const baseGender = getCanonicalBaseGender(form.genders.find(isBaseGenderLabel)) ||
      form.genders[0] ||
      initialPin.gender_identity;

    const comparer = (a, b) => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);

    if (form.icon && form.icon !== initialPin.icon) patch.icon = form.icon;

    const nextNickname = (form.nickname || "").trim();
    const initialNickname = (initialPin.nickname || "").trim();
    if (nextNickname && nextNickname !== initialNickname) {
      if (nextNickname.length > 12) throw new Error("Nickname must be 12 characters or fewer.");
      if (EMOJI_REGEX.test(nextNickname)) throw new Error("Nicknames cannot include emoji characters.");
      patch.nickname = nextNickname;
    }

    if (form.age && numAge !== initialPin.age) patch.age = numAge;
    if (comparer(normalizeStringList(form.genders), normalizeStringList(initialPin.genders))) {
      patch.genders = form.genders;
    }
    if (baseGender && baseGender !== initialPin.gender_identity) patch.gender_identity = baseGender;
    if (comparer(normalizeStringList(form.seeking), normalizeStringList(initialPin.seeking))) {
      patch.seeking = form.seeking;
    }
    if (comparer(normalizeStringList(form.interest_tags), normalizeStringList(initialPin.interest_tags))) {
      patch.interest_tags = form.interest_tags;
    }

    const nextNote = (form.note || "").trim() || null;
    const initialNote = (initialPin.note || "").trim() || null;
    if (nextNote !== initialNote) patch.note = nextNote;

    // contact_methods from selected channels
    const filteredContacts =
      validatedContacts ||
      (() => {
        const next = {};
        form.contact_channels.forEach((channel) => {
          const value = (form.contact_methods || {})[channel];
          if (value && value.trim() !== "") {
            next[channel] = value.trim();
          }
        });
        return next;
      })();
    if (comparer(normalizeContactObject(filteredContacts), normalizeContactObject(initialPin.contact_methods))) {
      patch.contact_methods = filteredContacts;
    }

    const isoCountry = (form.country || form.country_code || "").trim().toUpperCase();
    const initialCountry = (initialPin.country || initialPin.country_code || "").trim().toUpperCase();
    if (isoCountry && isoCountry !== initialCountry) {
      patch.country = isoCountry;
      patch.country_code = isoCountry;
    }

    const nextCity = (form.city || "").trim() || null;
    const initialCity = (initialPin.city || "").trim() || null;
    if (nextCity !== initialCity) patch.city = nextCity;

    const nextState = (form.state_province || "").trim() || null;
    const initialState = (initialPin.state_province || "").trim() || null;
    if (nextState !== initialState) patch.state_province = nextState;

    if (Boolean(form.never_delete) !== Boolean(initialPin.never_delete)) {
      patch.never_delete = Boolean(form.never_delete);
    }
    const initialDateInput = toDateInput(initialPin.expires_at);
    const nextDateInput = form.never_delete ? "" : form.expires_at || "";
    if (nextDateInput !== initialDateInput || (Boolean(form.never_delete) && initialPin.expires_at)) {
      patch.expires_at = nextDateInput ? `${nextDateInput}T23:59:00Z` : null;
    }

    if (
      locationDirty &&
      selectedLocation &&
      (selectedLocation.lat !== initialPin.lat || selectedLocation.lng !== initialPin.lng)
    ) {
      const randomized = randomizeLocation(selectedLocation, 500, 1500);
      patch.lat = randomized.lat;
      patch.lng = randomized.lng;
    }

    if (adminEmailChanged && adminEmailNormalized) {
      patch.__admin_email = adminEmailNormalized;
    }

    return patch;
  };

  const willRequireModeration = useMemo(() => {
    if (!initialPin) return true;
    if (initialPin.status !== "approved") return true;

    const nextNickname = (form.nickname || "").trim();
    const initialNickname = (initialPin.nickname || "").trim();
    if (nextNickname !== initialNickname) return true;

    const nextNote = (form.note || "").trim() || null;
    const initialNote = (initialPin.note || "").trim() || null;
    if (nextNote !== initialNote) return true;

    if (
      JSON.stringify(normalizeStringList(form.interest_tags)) !==
      JSON.stringify(normalizeStringList(initialPin.interest_tags))
    ) {
      return true;
    }

    const draftContacts = {};
    (form.contact_channels || []).forEach((channel) => {
      const val = (form.contact_methods || {})[channel];
      if (val && String(val).trim() !== "") {
        draftContacts[channel] = String(val).trim();
      }
    });
    if (
      JSON.stringify(normalizeContactObject(draftContacts)) !==
      JSON.stringify(normalizeContactObject(initialPin.contact_methods))
    ) {
      return true;
    }

    return false;
  }, [
    form.contact_channels,
    form.contact_methods,
    form.interest_tags,
    form.nickname,
    form.note,
    initialPin,
  ]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!pinId || !token) {
      setError("Missing pin id or token.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const trimmedNickname = (form.nickname || "").trim();
      if (!trimmedNickname) {
        setError("Nickname is required (up to 12 characters).");
        setSubmitting(false);
        return;
      }
      if (trimmedNickname.length > 12) {
        setError("Nickname must be 12 characters or fewer.");
        setSubmitting(false);
        return;
      }
      if (EMOJI_REGEX.test(trimmedNickname)) {
        setError("Nicknames cannot include emoji characters.");
        setSubmitting(false);
        return;
      }

      const ageNumber = Number(form.age);
      if (!form.age || Number.isNaN(ageNumber)) {
        setError("Enter your age (numbers only).");
        setSubmitting(false);
        return;
      }
      if (ageNumber < MIN_AGE || ageNumber > MAX_AGE) {
        setError(`Enter an age between ${MIN_AGE} and ${MAX_AGE}.`);
        setSubmitting(false);
        return;
      }

      if (!Array.isArray(form.genders) || form.genders.length === 0) {
        setError("Select at least one gender option.");
        setSubmitting(false);
        return;
      }
      const hasTransSelection = form.genders.some(isTransLabel);
      const baseGenderSelection = form.genders.find(isBaseGenderLabel);
      if (hasTransSelection && !baseGenderSelection) {
        setError("Select Man, Woman, or Non-binary in addition to Trans.");
        setSubmitting(false);
        return;
      }

      const interests = Array.isArray(form.interest_tags)
        ? form.interest_tags.filter(Boolean)
        : [];
      if (interests.length < 3) {
        setError("Select at least three interests so others can find you.");
        setSubmitting(false);
        return;
      }

      const contactChannels = Array.isArray(form.contact_channels) ? form.contact_channels : [];
      if (contactChannels.length === 0) {
        setError("Add at least one contact method.");
        setSubmitting(false);
        return;
      }
      const contactValidationErrors = {};
      const validatedContacts = {};
      contactChannels.forEach((channel) => {
        const value = (form.contact_methods || {})[channel] || "";
        const validation = validateContactValue(channel, value);
        if (!validation.valid) {
          contactValidationErrors[channel] = validation.message;
        } else if (validation.normalizedValue) {
          validatedContacts[channel] = validation.normalizedValue;
        } else if (value.trim()) {
          validatedContacts[channel] = value.trim();
        }
      });
      if (Object.keys(contactValidationErrors).length > 0) {
        setContactErrors(contactValidationErrors);
        const firstError = Object.values(contactValidationErrors)[0];
        setError(firstError || "Please add valid contact info before saving.");
        setSubmitting(false);
        return;
      }
      setContactErrors({});

      // Admin email handling
      const trimmedAdminEmail = (form.admin_email || "").trim();
      if (!hasAdminEmail && !trimmedAdminEmail) {
        setError("Add an admin email to receive your private edit/delete link.");
        setSubmitting(false);
        return;
      }
      let adminEmailNormalized = trimmedAdminEmail;
      let adminEmailChanged = false;
      if (trimmedAdminEmail) {
        const adminValidation = validateContactValue("Email", trimmedAdminEmail);
        if (!adminValidation.valid) {
          setError(adminValidation.message || "Please add a valid admin email.");
          setSubmitting(false);
          return;
        }
        adminEmailNormalized = adminValidation.normalizedValue || trimmedAdminEmail;
        adminEmailChanged = adminEmailNormalized !== (initialAdminEmail || "");
      }

      const patch = buildPatch(validatedContacts, adminEmailNormalized, adminEmailChanged);
      if (Object.keys(patch).length === 0) {
        setError("Change at least one field before saving.");
        setSubmitting(false);
        return;
      }
      const { data: updateResult, error: rpcError } = await supabase.rpc("update_pin_via_secret", {
        p_pin_id: pinId,
        p_secret_token: token,
        p_patch: patch,
        p_delete: false,
      });
      if (rpcError) throw rpcError;
      const secretRotated = Boolean(updateResult?.secret_rotated);
      const requiresModeration =
        typeof updateResult?.requires_moderation === "boolean"
          ? updateResult.requires_moderation
          : updateResult?.pin?.status !== "approved";

      if (secretRotated && adminEmailNormalized) {
        const statusTail = requiresModeration
          ? "Your pin is now pending review."
          : "Your changes are live on the map.";
        const rotationMsg = `We emailed a new private edit/delete link to ${adminEmailNormalized}. This link replaces the one you used. ${statusTail}`;
        setSuccess(rotationMsg);
        setCompletionMessage(rotationMsg);
        setHasCompleted(true);
      } else {
        const message = requiresModeration ? SAVE_PENDING_MESSAGE : SAVE_LIVE_MESSAGE;
        setSuccess(message);
        setCompletionMessage(message);
        setHasCompleted(true);
        await loadPin();
      }
    } catch (err) {
      setError(err.message || "Unable to update pin.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!pinId || !token) {
      setError("Missing pin id or token.");
      return;
    }
    if (!window.confirm("Delete this pin? This cannot be undone.")) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const { error: rpcError } = await supabase.rpc("update_pin_via_secret", {
        p_pin_id: pinId,
        p_secret_token: token,
        p_patch: {},
        p_delete: true,
      });
      if (rpcError) throw rpcError;
      setSuccess("Pin deleted.");
      setCompletionMessage("Pin deleted.");
      setHasCompleted(true);
    } catch (err) {
      setError(err.message || "Unable to delete pin.");
    } finally {
      setSubmitting(false);
    }
  };

  const interestOptionsForForm = useMemo(() => {
    const selected = Array.isArray(form.interest_tags) ? form.interest_tags : [];
    const selectedNormalized = new Set(selected.map((label) => normalizeLabel(label)));
    const combined = [
      ...selected,
      ...(bubbleOptions?.interest_tags || []),
      ...(customInterestOptions || []),
    ];
    const seen = new Set();

    const deduped = combined.filter((label) => {
      const key = normalizeLabel(label);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    return deduped.sort((a, b) => {
      const aKey = normalizeLabel(a);
      const bKey = normalizeLabel(b);
      const aSelected = selectedNormalized.has(aKey);
      const bSelected = selectedNormalized.has(bKey);
      if (aSelected !== bSelected) return aSelected ? -1 : 1;
      const countA = interestPopularity?.get?.(aKey) || 0;
      const countB = interestPopularity?.get?.(bKey) || 0;
      if (countA !== countB) return countB - countA;
      return a.localeCompare(b);
    });
  }, [bubbleOptions?.interest_tags, customInterestOptions, form.interest_tags, interestPopularity]);

  const selectedBaseEmoji = useMemo(() => getBaseEmoji(form.icon), [form.icon]);
  const skinToneOptions = SKIN_TONE_GROUPS[selectedBaseEmoji] || [];
  const hasSkinToneOptions = Boolean(skinToneOptions.length > 1);

  return {
    form,
    setForm,
    selectedLocation,
    setSelectedLocation,
    setLocationFromMap,
    locationDirty,
    locationLabel,
    locationDetails,
    loading,
    error,
    success,
    submitting,
    setError,
    setSuccess,
    fatalError,
    hasCompleted,
    completionMessage,
    hasAdminEmail,
    contactErrors,
    selectedBaseEmoji,
    skinToneOptions,
    hasSkinToneOptions,
    handleChange,
    handleContactChannels,
    handleContactInput,
    handleGenderChange,
    handleEmojiSelect,
    handleSubmit,
    handleDelete,
    interestOptionsForForm,
    contactOptionList,
    initialPin,
    willRequireModeration,
  };
}

export default usePinEditForm;
