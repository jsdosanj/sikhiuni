// Machine translation of the page (gaps G18, G19 in sikhi.io's
// docs/compliance/2026-12-02-grc-ai.md): Gurbani and Gurmukhi quotations are
// never machine translated, a note is shown while a translated view is on, and
// the code comments and the AI policy page say what the code does.
// No AI provider is called: env.AI is a mock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { readFileSync } from 'node:fs';
import { collectTranslatable, updateMtNote, MT_NOTE_EN, MT_SWITCH_EN } from '../web/src/lib/machine-translation';
import { onRequestPost } from '../functions/api/translate.js';

let browser: Window;
beforeEach(() => { browser = new Window({ url: 'https://sikhiuni.com/departments/the-sciences' }); });
afterEach(() => { browser.happyDOM.abort(); });

function mainWith(html: string) {
  browser.document.body.innerHTML = `<main id="main">${html}</main>`;
  return browser.document.getElementById('main') as unknown as Element;
}
const texts = (main: Element) => collectTranslatable(main).map((n) => (n.nodeValue || '').trim()).filter(Boolean);

describe('what the page sends for machine translation', () => {
  it('never sends Gurmukhi, or the English printed beside a Gurmukhi line', () => {
    const main = mainWith(`
      <section><div class="sc-copy">
        <p class="sc-verse" lang="pa">ਕੇਤੇ ਪਵਣ ਪਾਣੀ ਵੈਸੰਤਰ ॥</p>
        <p class="sc-trans">How many winds, waters, fires.</p>
      </div></section>
      <p>Mixed line ਸਤਿ ਨਾਮੁ in one text node</p>
      <p><span>ਵਾਹਿਗੁਰੂ</span> English after an unmarked Gurmukhi span</p>
      <blockquote>An English quotation</blockquote>
      <p translate="no">Marked translate no</p>
      <div class="shabad">Shabad wrapper text</div>
      <p class="intro">This department reads modern cosmology.</p>
    `);
    const sent = texts(main);
    expect(sent).toEqual(['This department reads modern cosmology.']);
    expect(sent.join(' ')).not.toMatch(/[਀-੿]/);
  });

  it('still sends ordinary interface and prose text', () => {
    const main = mainWith('<h1>Free courses</h1><p>Browse the catalogue.</p><button>Start</button>');
    expect(texts(main)).toEqual(['Free courses', 'Browse the catalogue.', 'Start']);
  });
});

describe('machine-translation note', () => {
  function note() {
    browser.document.body.innerHTML =
      '<div id="su-mt-note" hidden><span data-mt-text></span><button data-mt-english></button></div>';
    return browser.document.getElementById('su-mt-note') as unknown as HTMLElement;
  }

  it('is hidden in English', () => {
    const n = note();
    updateMtNote(n, 'en', {});
    expect(n.hidden).toBe(true);
  });

  it('shows in English when the language has no strings for it', () => {
    const n = note();
    updateMtNote(n, 'es', {});
    expect(n.hidden).toBe(false);
    expect(n.querySelector('[data-mt-text]')!.textContent).toBe(MT_NOTE_EN);
    expect(n.querySelector('[data-mt-english]')!.textContent).toBe(MT_SWITCH_EN);
    expect(n.getAttribute('lang')).toBe('en');
    expect(MT_NOTE_EN + ' ' + MT_SWITCH_EN).toBe(
      'This page was translated by machine and may contain errors. Switch to English for the original.',
    );
  });

  it('uses the chosen language when its strings exist', () => {
    const n = note();
    updateMtNote(n, 'ar', { 'mt.note': 'ترجمة آلية', 'mt.switch': 'English' });
    expect(n.querySelector('[data-mt-text]')!.textContent).toBe('ترجمة آلية');
    expect(n.getAttribute('lang')).toBe('ar');
    expect(n.getAttribute('dir')).toBe('rtl');
  });

  it('is wired into the layout, outside <main> and never itself translated', () => {
    const base = readFileSync('web/src/layouts/Base.astro', 'utf8');
    expect(base).toMatch(/<\/main>\s*<!--[\s\S]*?-->\s*<div id="su-mt-note"[^>]*data-no-i18n[^>]*translate="no"/);
    expect(base).toContain('updateMtNote(document.getElementById(\'su-mt-note\'), lang, d)');
    expect(base).toContain('collectTranslatable(main)');
  });
});

describe('POST /api/translate', () => {
  it('returns Gurmukhi unchanged and never sends it to the model', async () => {
    const run = vi.fn(async (_model: string, input: { text: string }) => ({ translated_text: `ES:${input.text}` }));
    // A daily budget meter that always has room (budget rules: translate-budget.test.ts).
    const DB = { prepare: () => ({ bind: () => ({ run: async () => ({ meta: { changes: 1 } }) }) }) };
    const env = { AI: { run }, DB };
    const request = new Request('https://sikhiuni.com/api/translate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lang: 'es', texts: ['Hello', 'ਸਤਿ ਨਾਮੁ', 'Truth is ਸਤਿ'] }),
    });
    const res = await onRequestPost({ request, env } as any);
    const body = await res.json();
    expect(body.translations).toEqual(['ES:Hello', 'ਸਤਿ ਨਾਮੁ', 'Truth is ਸਤਿ']);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1].text).toBe('Hello');
  });

  it('its comment matches the code: course pages opt out, other prose can be translated', () => {
    const src = readFileSync('functions/api/translate.js', 'utf8');
    expect(src).not.toContain('Course content is NOT translated (English-only)');
    expect(src).toContain('Course pages (/course/[id])');
    const course = readFileSync('web/src/pages/course/[id].astro', 'utf8');
    expect(course).toMatch(/<Base[^>]*autoTranslate=\{false\}/);
  });
});

describe('AI policy page', () => {
  it('describes how the site itself uses AI, not only crawlers', () => {
    const page = readFileSync('web/src/pages/ai-policy.astro', 'utf8');
    expect(page).toContain('How this site uses AI');
    expect(page).toContain('Cloudflare Workers AI');
    expect(page).toContain('Gurbani and other Gurmukhi text is never machine translated');
    const ours = page.slice(page.indexOf('How this site uses AI'), page.indexOf('<div class="callout">'));
    expect(ours).not.toMatch(/\bcompl(y|ies|iant)\b/i);
  });
});
