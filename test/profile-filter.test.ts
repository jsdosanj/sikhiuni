// Screen name and bio filter (functions/api/_profile-filter.js). The point of these
// tests is both halves: clear abuse, sexual content and contact requests are blocked,
// and ordinary Punjabi and Sikh names, bios and dates are not.
import { describe, it, expect } from "vitest";
import { checkScreenName, checkBio, hasPhoneNumber, NAME_MESSAGES, BIO_MESSAGES } from "../functions/api/_profile-filter.js";

const SIKH_NAMES = [
  "Gurpreet Singh", "Harjit Kaur", "Manpreet Kaur Sandhu", "Sukhwinder Singh Dhillon", "Jaswant Singh Gill",
  "Kulwinder Kaur Sidhu", "Balwinder Singh Grewal", "Simranjit Kaur", "Navdeep Singh Bhangu", "Amritpal Singh Chahal",
  "Dilpreet Kaur Cheema", "Taranjit Singh Dhaliwal", "Inderjit Kaur Kang", "Paramjit Singh Phull", "Satnam Singh Bains",
  "Hardeep Singh Sekhon", "Rajwinder Kaur Johal", "Gurdas Singh Atwal", "Dalbir Singh Basra", "Tejinder Kaur Bassi",
  "Bhupinder Singh Pannu", "Ravinder Kaur Randhawa", "Mohinder Singh Shergill", "Harpal Singh Sohal", "Kiranjit Kaur Uppal",
  "Sukhdev Singh Virk", "Gurmukh Singh Chadha", "Jasleen Kaur Chaudhary", "Sikander Singh Mann", "Lakhvir Singh Gandhi",
  "Charanjit Singh Grandi", "Jagjit Singh Lund", "Ajaib Singh Sundar", "Prabhjot Kaur Kalsi", "Mandeep Singh Ghuman",
  "Bhai Randhir Singh", "Giani Ditt Singh", "Dr. J.S. Grewal", "S. Kapur Singh", "Prof. Puran Singh",
  "Arjan Dev 1984", "Kaur 4 life", "Fatehvir Singh Sahota", "Gurbaksh Singh Dhillon", "Avtar Singh Bhangi",
  "ਗੁਰਪ੍ਰੀਤ ਸਿੰਘ", "ਹਰਜੀਤ ਕੌਰ", "Nihang Singh Khalsa", "Sant Singh Maskeen", "Kirpal Singh Essex",
];

describe("screen names: ordinary Sikh and Punjabi names pass", () => {
  it.each(SIKH_NAMES)("%s", (n) => expect(checkScreenName(n)).toBeNull());
  it("empty and missing names pass (other rules handle those)", () => {
    expect(checkScreenName("")).toBeNull();
    expect(checkScreenName(null as any)).toBeNull();
  });
});

describe("screen names: blocked", () => {
  it.each([
    ["Jas the paki", "slur"], ["N1gger lover", "slur"], ["xxfaggotxx", "slur"], ["bhenchod singh", "slur"], ["ragheadkiller", "slur"],
    ["Sexy Kaur", "sexual"], ["onlyfans.jas", "sexual"], ["p0rn king", "sexual"], ["send nudes", "sexual"],
    ["Jas 07700 900123", "contact"], ["+91 98765 43210", "contact"], ["DM me on snap", "contact"], ["add me on insta", "contact"],
    ["snap: jas_1984", "contact"], ["telegram @jaskaur", "contact"], ["hmu on whatsapp", "contact"],
    ["jas.com", "link"], ["www.jas.co.uk", "link"], ["https://x.example", "link"], ["jas@example", "link"], ["@jaskaur", "link"], ["jas dot com", "link"],
  ])("%s is blocked as %s", (n, code) => {
    const r = checkScreenName(n);
    expect(r && r.code).toBe(code);
    expect(r!.message).toBe((NAME_MESSAGES as any)[code]);
  });
});

describe("bios", () => {
  it.each([
    "I teach Gurbani santhya and kirtan at our local gurdwara. Taught from 2001-2010 in Southall.",
    "Guru Nanak Dev Ji (1469-1539) and Guru Angad Dev Ji (1504-1552) are the focus of my classes.",
    "Research on the Bhangi misl and the Sikh empire. Visit https://example.org for my publications.",
    "Graduated summa cum laude. Contact me through the course messages.",
    "Sessions run in English and Punjabi. Signal processing engineer by day.",
    "ਮੈਂ ਗੁਰਬਾਣੀ ਸੰਥਿਆ ਸਿਖਾਉਂਦਾ ਹਾਂ।",
  ])("passes: %s", (b) => expect(checkBio(b)).toBeNull());

  it.each([
    ["You are all retards", "slur"], ["Ask me for sex chat", "sexual"], ["Check my OnlyFans", "sexual"],
    ["WhatsApp me on 07700 900 123", "contact"], ["Message me on telegram for private lessons", "contact"],
    ["my snap is jas1984", "contact"], ["Join https://t.me/jasgroup", "contact"], ["wa.me/447700900123", "contact"],
  ])("blocked: %s (%s)", (b, code) => {
    const r = checkBio(b);
    expect(r && r.code).toBe(code);
    expect(r!.message).toBe((BIO_MESSAGES as any)[code]);
  });

  it("links are allowed in bios, unlike screen names", () => {
    expect(checkBio("My site: www.example.org")).toBeNull();
    expect(checkScreenName("www.example.org")).not.toBeNull();
  });
});

describe("phone numbers versus dates", () => {
  it.each(["07700 900123", "+44 7700 900123", "(555) 123-4567", "9876543210", "+91-98765-43210"])("%s is a phone number", (s) => expect(hasPhoneNumber(s)).toBe(true));
  it.each(["1984", "2001-2010", "1699 1708 1716", "1469-1539 1504-1552", "Ang 1429", "Vaar 22 Pauri 3"])("%s is not", (s) => expect(hasPhoneNumber(s)).toBe(false));
});

describe("messages", () => {
  it("are UK English with no em dash and no exclamation mark", () => {
    for (const m of [...Object.values(NAME_MESSAGES), ...Object.values(BIO_MESSAGES)]) {
      expect(m).not.toMatch(/[—!]/);
    }
  });
});
