import { supabase } from "../supabaseClient";

const PAGE_SIZE = 1000;

const baseDefaultOptions = {
  gender_identity: ["Man", "Woman", "Non-binary", "Trans"],
  seeking: ["Men", "Women", "Non-binary", "Trans"],
  interest_tags: [
    "Giving Haircuts",
    "Receiving Haircuts",
    "Short Hair",
    "Medium Hair",
    "Long Hair",
    "Hair Play",
    "Shaving",
    "Facial Hair",
    "Body Hair",
    "Buzzcuts",
    "Flattops",
    "Bobs",
    "MPB",
    "BDSM",
    "Bleaching/Dye",
  ],
  contact_methods: [
    "Email",
    "Discord",
    "Reddit",
    "Instagram",
    "Snapchat",
    "Tumblr",
    "X/Twitter",
    "Youtube",
    "Website",
    "OnlyFans",
    "Recon",
    "Signal",
    "Telegram",
    "WhatsApp",
    "Bluesky",
  ],
};

const cloneOptions = (options) => ({
  gender_identity: [...options.gender_identity],
  seeking: [...options.seeking],
  interest_tags: [...options.interest_tags],
  contact_methods: [...options.contact_methods],
});

const buildStatusMap = (options) => ({
  gender_identity: Object.fromEntries(options.gender_identity.map((label) => [label.toLowerCase(), "approved"])),
  seeking: Object.fromEntries(options.seeking.map((label) => [label.toLowerCase(), "approved"])),
  interest_tags: Object.fromEntries(options.interest_tags.map((label) => [label.toLowerCase(), "approved"])),
  contact_methods: Object.fromEntries(options.contact_methods.map((label) => [label.toLowerCase(), "approved"])),
});

const buildApprovedLabelMap = (options) => ({
  gender_identity: Object.fromEntries(options.gender_identity.map((label) => [label.toLowerCase(), label])),
  seeking: Object.fromEntries(options.seeking.map((label) => [label.toLowerCase(), label])),
  interest_tags: Object.fromEntries(options.interest_tags.map((label) => [label.toLowerCase(), label])),
  contact_methods: Object.fromEntries(options.contact_methods.map((label) => [label.toLowerCase(), label])),
});

export const defaultBubbleOptions = cloneOptions(baseDefaultOptions);

export const defaultStatusMap = buildStatusMap(baseDefaultOptions);

export const defaultApprovedLabelMap = buildApprovedLabelMap(baseDefaultOptions);

export const getDefaultBubbleOptions = () => cloneOptions(baseDefaultOptions);

export const getDefaultStatusMap = () => ({
  gender_identity: { ...defaultStatusMap.gender_identity },
  seeking: { ...defaultStatusMap.seeking },
  interest_tags: { ...defaultStatusMap.interest_tags },
  contact_methods: { ...defaultStatusMap.contact_methods },
});

export const getDefaultApprovedLabelMap = () => ({
  gender_identity: { ...defaultApprovedLabelMap.gender_identity },
  seeking: { ...defaultApprovedLabelMap.seeking },
  interest_tags: { ...defaultApprovedLabelMap.interest_tags },
  contact_methods: { ...defaultApprovedLabelMap.contact_methods },
});

const normalizeStatus = (value) => {
  if (value === "pending" || value === "rejected") return value;
  return "approved";
};

export async function fetchBubbleOptions(client = supabase) {
  if (!client) {
    return {
      options: getDefaultBubbleOptions(),
      statusMap: getDefaultStatusMap(),
      approvedLabelMap: getDefaultApprovedLabelMap(),
    };
  }

  const rows = [];
  let offset = 0;
  let fetchError = null;

  while (true) {
    const { data, error } = await client
      .from("bubble_options")
      .select("id, field, label, status")
      .order("created_at", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) {
      fetchError = error;
      break;
    }

    const batch = data || [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  if (fetchError || rows.length === 0) {
    console.error("Falling back to default bubbles", fetchError?.message);
    return {
      options: getDefaultBubbleOptions(),
      statusMap: getDefaultStatusMap(),
      approvedLabelMap: getDefaultApprovedLabelMap(),
    };
  }

  const options = {
    gender_identity: [],
    seeking: [],
    interest_tags: [],
    contact_methods: [],
  };

  // Initialize statusMap & approvedLabelMap cleanly from DB rows (not pre-seeded defaults)
  // so deleted or rejected bubbles never leak through as "approved".
  const statusMap = {
    gender_identity: {},
    seeking: {},
    interest_tags: {},
    contact_methods: { ...defaultStatusMap.contact_methods },
  };

  const approvedLabelMap = {
    gender_identity: {},
    seeking: {},
    interest_tags: {},
    contact_methods: { ...defaultApprovedLabelMap.contact_methods },
  };

  const rowCountsByField = {
    gender_identity: 0,
    seeking: 0,
    interest_tags: 0,
  };

  rows.forEach((row) => {
    if (!options[row.field] || row.field === "contact_methods") return;
    const rawLabel = row.label?.toString?.().trim();
    if (!rawLabel) return;
    const key = rawLabel.toLowerCase();
    const status = normalizeStatus(row.status);
    rowCountsByField[row.field] = (rowCountsByField[row.field] || 0) + 1;
    statusMap[row.field][key] = status;
    if (status === "approved") {
      if (!approvedLabelMap[row.field][key]) {
        options[row.field].push(rawLabel);
      }
      approvedLabelMap[row.field][key] = rawLabel;
    }
  });

  // Fall back to base defaults only if the DB has zero rows at all for a field
  ["gender_identity", "seeking", "interest_tags"].forEach((field) => {
    if (rowCountsByField[field] === 0) {
      options[field] = [...baseDefaultOptions[field]];
      statusMap[field] = { ...defaultStatusMap[field] };
      approvedLabelMap[field] = { ...defaultApprovedLabelMap[field] };
    }
  });

  // Always hardcode contact methods (do not source from backend)
  options.contact_methods = [...baseDefaultOptions.contact_methods];
  statusMap.contact_methods = { ...defaultStatusMap.contact_methods };
  approvedLabelMap.contact_methods = { ...defaultApprovedLabelMap.contact_methods };

  return { options, statusMap, approvedLabelMap };
}

export async function addBubbleOption(field, label, status = "approved", client = supabase) {
  const { data, error } = await client
    .from("bubble_options")
    .insert({ field, label, status: normalizeStatus(status) })
    .select()
    .single();

  if (error) throw error;
  return data;
}

const escapeLikePattern = (value) => value.replace(/[%_\\]/g, "\\$&");

export async function ensurePendingBubbleOption(field, label, client = supabase) {
  if (!label || !client) return null;
  const normalizedLabel = label.trim();
  if (!normalizedLabel) return null;

  const { data: existingRows, error: fetchError } = await client
    .from("bubble_options")
    .select("id, status")
    .eq("field", field)
    .ilike("label", escapeLikePattern(normalizedLabel))
    .limit(1);

  if (!fetchError && existingRows && existingRows.length > 0) {
    return existingRows[0];
  }

  return addBubbleOption(field, normalizedLabel, "pending", client);
}
