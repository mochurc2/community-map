const SKIN_TONE_GROUPS = {
  "👋": ["👋", "👋🏻", "👋🏼", "👋🏽", "👋🏾", "👋🏿"],
  "💅": ["💅", "💅🏻", "💅🏼", "💅🏽", "💅🏾", "💅🏿"],
  "👱‍♀️": ["👱‍♀️", "👱🏻‍♀️", "👱🏼‍♀️", "👱🏽‍♀️", "👱🏾‍♀️", "👱🏿‍♀️"],
  "👱‍♂️": ["👱‍♂️", "👱🏻‍♂️", "👱🏼‍♂️", "👱🏽‍♂️", "👱🏾‍♂️", "👱🏿‍♂️"],
  "👨": ["👨", "👨🏻", "👨🏼", "👨🏽", "👨🏾", "👨🏿"],
  "👩": ["👩", "👩🏻", "👩🏼", "👩🏽", "👩🏾", "👩🏿"],
  "👴": ["👴", "👴🏻", "👴🏼", "👴🏽", "👴🏾", "👴🏿"],
  "👵": ["👵", "👵🏻", "👵🏼", "👵🏽", "👵🏾", "👵🏿"],
  "👸": ["👸", "👸🏻", "👸🏼", "👸🏽", "👸🏾", "👸🏿"],
  "🤴": ["🤴", "🤴🏻", "🤴🏼", "🤴🏽", "🤴🏾", "🤴🏿"],
  "💇‍♂️": ["💇‍♂️", "💇🏻‍♂️", "💇🏼‍♂️", "💇🏽‍♂️", "💇🏾‍♂️", "💇🏿‍♂️"],
  "💇‍♀️": ["💇‍♀️", "💇🏻‍♀️", "💇🏼‍♀️", "💇🏽‍♀️", "💇🏾‍♀️", "💇🏿‍♀️"],
  "👭": ["👭", "👭🏻", "👭🏼", "👭🏽", "👭🏾", "👭🏿"],
  "👩‍🤝‍👨": ["👩‍🤝‍👨", "👩🏻‍🤝‍👨🏻", "👩🏼‍🤝‍👨🏼", "👩🏽‍🤝‍👨🏽", "👩🏾‍🤝‍👨🏾", "👩🏿‍🤝‍👨🏿"],
  "👬": ["👬", "👬🏻", "👬🏼", "👬🏽", "👬🏾", "👬🏿"],
};

const EMOJI_CHOICES = [
  "😊", "😅", "😁", "😉", "😇", "😘", "😍", "😋", "😜", "😏",
  "😵", "😎", "🤓", "😳", "😈", "👻", "🤠", "😺", "😽", "🙈", "🙉",
  "🙊", "👽", "💋", "💦", "👋", "💅", "👀", "👅", "👄", "👱‍♀️",
  "👱‍♂️", "👨", "👩", "👴", "👵", "👸", "🤴", "💇‍♂️", "💇‍♀️", "👭",
  "👩‍🤝‍👨", "👬", "🐵", "🐺", "🐱", "🐴", "🐷", "🐖", "🐽", "🍆",
  "🍑", "💈", "🌚", "🌝", "🌞", "🌈", "🔥", "✨", "🔒", "⛓️",
  "❤️", "🧡", "💛", "💚", "💙", "💜", "🤎", "🖤", "🤍", "🪒", "✂️",
];

const MIN_AGE = 18;
const MAX_AGE = 120;
const EMOJI_REGEX = /\p{Extended_Pictographic}/u;

const CONTACT_PLACEHOLDERS = {
  Email: "name@example.com",
  Discord: "username1234",
  Reddit: "u/username",
  Instagram: "@username",
  Snapchat: "@username",
  Tumblr: "username",
  "X/Twitter": "@username",
  Youtube: "Full YouTube link",
  Website: "https://example.com",
  OnlyFans: "@username",
  Recon: "username only",
  recon: "username only",
  "recon.com": "username only",
  Signal: "+1 555 123 4567",
  Telegram: "@username or t.me/link",
  WhatsApp: "+1 555 123 4567",
  Bluesky: "@name.bsky.social",
};

const CONTACT_CHANNELS = [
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
];

export {
  SKIN_TONE_GROUPS,
  EMOJI_CHOICES,
  MIN_AGE,
  MAX_AGE,
  EMOJI_REGEX,
  CONTACT_PLACEHOLDERS,
  CONTACT_CHANNELS,
};