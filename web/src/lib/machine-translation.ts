// Rules for the whole-page machine translation in layouts/Base.astro
// (Workers AI via functions/api/translate.js). Kept in one module so the
// layout and the tests use the same code.
//
// The owner's rule: Gurbani and Gurmukhi quotations are never machine
// translated. That covers the Gurmukhi itself AND the English printed beside
// it (an English line next to a verse is that verse's translation; sending
// it through a machine translator is machine-translating Gurbani).

/** Gurmukhi block (U+0A00 to U+0A7F). */
export const GURMUKHI = /[\u0A00-\u0A7F]/;

/** Native scripts the translator must never touch. */
export const NATIVE_SCRIPT =
  /[؀-ۿऀ-ॿঀ-৿਀-੿଀-୿஀-௿ఀ-౿ಀ-೿ഀ-ൿ฀-๿぀-ヿ一-鿿가-힯]/;

/** Ancestors that switch translation off for everything inside them. */
export const SKIP_SELECTOR = [
  '.gur', '[lang="pa"]', 'script', 'style', 'code', 'pre',
  '[data-i18n]', '[data-no-i18n]', '[translate="no"]',
  'blockquote', 'q', '.shabad', '.gurbani', '[data-gurbani]', '#su-mt-note',
].join(',');

/** "Line" elements: a verse and its translation are usually siblings of these. */
const LINE_SELECTOR = 'p,li,dd,dt,td,th,h1,h2,h3,h4,h5,h6,figcaption,caption,label';

const holdsGurmukhi = (el: Element | null | undefined) => !!el && GURMUKHI.test(el.textContent || '');

/**
 * True when this text node may be sent for machine translation.
 * `root` is the translated region (<main id="main">).
 */
export function canMachineTranslate(node: Text, root: Element): boolean {
  const text = node.nodeValue || '';
  if (!/[A-Za-z]/.test(text) || NATIVE_SCRIPT.test(text)) return false;

  let el: Element | null = node.parentElement;
  const stop = root.parentElement;
  while (el && el !== stop) {
    if (el.matches && el.matches(SKIP_SELECTOR)) return false;
    el = el.parentElement;
  }

  // English inside a line that holds Gurmukhi, or in a line right next to a
  // Gurmukhi line, is treated as part of a Gurbani quotation.
  const line = node.parentElement?.closest(LINE_SELECTOR);
  if (line && root.contains(line)) {
    if (holdsGurmukhi(line)) return false;
    if (holdsGurmukhi(line.previousElementSibling) || holdsGurmukhi(line.nextElementSibling)) return false;
  }
  return true;
}

/** Collect the text nodes of `root` that may be machine translated. */
export function collectTranslatable(root: Element): Text[] {
  const doc = root.ownerDocument;
  const out: Text[] = [];
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  let n: Node | null;
  while ((n = walker.nextNode())) {
    if (canMachineTranslate(n as Text, root)) out.push(n as Text);
  }
  return out;
}

export const MT_NOTE_EN = 'This page was translated by machine and may contain errors.';
export const MT_SWITCH_EN = 'Switch to English for the original.';

/**
 * Show or hide the machine-translation note for the active language.
 * Uses the language's own strings (dictionary keys `mt.note` and `mt.switch`)
 * when they exist, English otherwise. The note is never machine translated.
 */
export function updateMtNote(note: HTMLElement | null, lang: string, dict: Record<string, string> = {}) {
  if (!note) return;
  if (!lang || lang === 'en') { note.hidden = true; return; }
  const localised = typeof dict['mt.note'] === 'string' && typeof dict['mt.switch'] === 'string';
  const textEl = note.querySelector('[data-mt-text]');
  const switchEl = note.querySelector('[data-mt-english]');
  if (textEl) textEl.textContent = localised ? dict['mt.note'] : MT_NOTE_EN;
  if (switchEl) switchEl.textContent = localised ? dict['mt.switch'] : MT_SWITCH_EN;
  note.setAttribute('lang', localised ? lang : 'en');
  note.setAttribute('dir', localised && (lang === 'ar' || lang === 'ur') ? 'rtl' : 'ltr');
  note.hidden = false;
}
