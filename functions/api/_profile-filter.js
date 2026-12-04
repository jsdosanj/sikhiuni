// Screen name and bio filter (UK Online Safety Act risk assessment, 4 December 2026:
// "word and link filter on screen names and bios"). One list, one place: every route
// that lets a person set or change a display name or a bio calls checkScreenName /
// checkBio here and returns the message as a 400.
//
// What it blocks, and only this:
//   - clear slurs and strong sexual insults (whole words, plus a few long, unambiguous
//     terms inside run-together text);
//   - sexual content (whole words and short phrases);
//   - contact requests of the kind used to move a young person off the platform: a
//     phone number, "DM me on snap", "add me on insta", "my telegram: ...", and direct
//     links to messaging apps (wa.me, t.me and similar);
//   - in screen names only: links, web addresses, email addresses and @handles.
//
// It is deliberately narrow. Matching is on whole words, so ordinary Punjabi and Sikh
// names (Gurpreet, Sukhwinder, Randhawa, Bhangu, Dhaliwal and so on) pass; the tests
// check a list of common names. Caste terms are NOT listed: several are also community
// names or Sikh history (the Bhangi misl, for one), so they wait for the owner's reviewed
// list (OSA action list, item 10). Gurmukhi and Shahmukhi text is not filtered yet.
// A person still decides every removal; this is a speed bump at the point of entry.

const LEET = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };

/** Lower case, accents removed, common character swaps undone. */
function fold(s) {
  return String(s == null ? "" : s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}
function words(s) {
  return fold(s).replace(/[0-9@$!]/g, (c) => LEET[c] || c).split(/[^a-z]+/).filter(Boolean);
}
function squashed(s) {
  return words(s).join("");
}

// Whole-word slurs and strong sexual insults (English, and Punjabi/Hindi transliterated).
const SLUR_WORDS = new Set([
  "nigger", "niggers", "nigga", "niggas", "faggot", "faggots", "fag", "fags", "kike", "kikes",
  "paki", "pakis", "chink", "chinks", "spic", "spics", "gook", "gooks", "wetback", "wetbacks",
  "tranny", "trannies", "raghead", "ragheads", "towelhead", "towelheads", "coon", "coons",
  "retard", "retards", "katua", "katwa",
  "bhenchod", "behenchod", "bhenchood", "madarchod", "maderchod", "madharchod", "bhosdike",
  "bhosadike", "chutiya", "chutia", "chutya", "gandu", "gaandu", "randi",
]);
// Long enough to be unambiguous inside run-together text ("xxniggerxx").
const SLUR_INSIDE = ["nigger", "faggot", "towelhead", "raghead", "bhenchod", "behenchod", "madarchod", "bhosdike", "chutiya", "motherfucker"];

const SEXUAL_WORDS = new Set([
  "porn", "porno", "porns", "pornhub", "xxx", "nudes", "onlyfans", "horny", "sexy", "sexting",
  "sext", "nsfw", "milf", "boobs", "tits", "cock", "pussy", "blowjob", "handjob", "hentai",
  "xvideos", "xhamster", "camgirl", "fuckme",
]);
const SEXUAL_INSIDE = ["onlyfans", "pornhub", "xvideos", "xhamster"];
const SEXUAL_PHRASES = [
  /\bsex\s*(chat|cam|video|videos|pics?|photos?)\b/,
  /\bsend\s+(me\s+)?(nudes|pics|photos|selfies)\b/,
  /\b18\s*\+\s*(content|only|pics|videos?)\b/,
];

// Messaging apps. The first list is used with "message me on ...", the second also with
// "snap: name" (words like "line" or "signal" are too common for that second form).
const APP_ANY = "snap|snapchat|sc|insta|instagram|ig|telegram|tg|tele|whatsapp|whats app|watsapp|whatsap|wa|kik|discord|signal|wickr|viber|wechat|tiktok|tt|facebook|fb|messenger|skype|threema";
const APP_HANDLE = "snap|snapchat|insta|instagram|ig|telegram|whatsapp|watsapp|kik|discord|wickr|viber|wechat|tiktok";
const CONTACT_PATTERNS = [
  new RegExp(`\\b(dm|pm|message|msg|text|add|follow|hmu|hit me up|contact|find|reach|ping|chat|talk|speak|call)\\b[\\s\\w]{0,12}?\\b(on|at|via|over|in|@)\\s*(${APP_ANY})\\b`),
  new RegExp(`\\b(my\\s+)?(${APP_HANDLE})\\s*(id|handle|username|user|name|no|number|num)?\\s*[:=@-]\\s*@?[a-z0-9._]{2,}`),
  new RegExp(`\\bmy\\s+(${APP_HANDLE})\\s+is\\b`),
  /\b(wa\.me|t\.me|telegram\.me|snapchat\.com\/add|kik\.me|discord\.gg|discord\.com\/invite|chat\.whatsapp\.com|m\.me)\b/,
];

/** True when the text holds something that reads as a phone number (not a run of years). */
export function hasPhoneNumber(text) {
  const s = String(text == null ? "" : text);
  const re = /\+?\(?\d[\d\s().-]{6,}\d/g;
  let m;
  while ((m = re.exec(s))) {
    const run = m[0];
    const digits = run.replace(/\D/g, "");
    const groups = run.split(/[^\d]+/).filter(Boolean);
    if (run.startsWith("+") && digits.length >= 9 && digits.length <= 15) return true;
    if (digits.length < 10 || digits.length > 15) continue;
    // "1469-1539 1504-1552": dates and year ranges, not a number.
    if (groups.every((g) => g.length === 4)) continue;
    return true;
  }
  return false;
}

const TLDS = "com|net|org|io|ly|me|co|app|xyz|info|ru|tk|gg|link|site|online|uk|in|ca|au|us|biz|tv|live|store|shop|club|page|dev";
const LINK_IN_NAME = new RegExp(`(https?:|www\\.|\\b[a-z0-9-]+\\s*(\\.|\\[dot\\]|\\(dot\\)|\\sdot\\s)\\s*(${TLDS})\\b|@)`);

function slurOrSexual(text) {
  const w = words(text);
  const joined = squashed(text);
  if (w.some((x) => SLUR_WORDS.has(x)) || SLUR_INSIDE.some((x) => joined.includes(x))) return "slur";
  const f = fold(text);
  if (w.some((x) => SEXUAL_WORDS.has(x)) || SEXUAL_INSIDE.some((x) => joined.includes(x)) || SEXUAL_PHRASES.some((re) => re.test(f))) return "sexual";
  return null;
}
function contactRequest(text) {
  if (hasPhoneNumber(text)) return true;
  const f = fold(text);
  return CONTACT_PATTERNS.some((re) => re.test(f));
}

export const NAME_MESSAGES = {
  slur: "That name contains a slur or an offensive word. Please choose another.",
  sexual: "That name contains sexual content. Please choose another.",
  contact: "Please don't put a phone number, or a request to contact you on another app, in your name.",
  link: "Please don't put a link, web address, email address or @handle in your name.",
};
export const BIO_MESSAGES = {
  slur: "Your bio contains a slur or an offensive word. Please remove it.",
  sexual: "Your bio contains sexual content. Please remove it.",
  contact: "Please remove the phone number, or the request to contact you on another app, from your bio.",
};

/** null when the screen name is acceptable, else { code, message }. */
export function checkScreenName(name) {
  if (name == null || name === "") return null;
  const bad = slurOrSexual(name);
  if (bad) return { code: bad, message: NAME_MESSAGES[bad] };
  if (contactRequest(name)) return { code: "contact", message: NAME_MESSAGES.contact };
  if (LINK_IN_NAME.test(fold(name))) return { code: "link", message: NAME_MESSAGES.link };
  return null;
}

/** null when the bio is acceptable, else { code, message }. Links are allowed in bios. */
export function checkBio(bio) {
  if (bio == null || bio === "") return null;
  const bad = slurOrSexual(bio);
  if (bad) return { code: bad, message: BIO_MESSAGES[bad] };
  if (contactRequest(bio)) return { code: "contact", message: BIO_MESSAGES.contact };
  return null;
}
