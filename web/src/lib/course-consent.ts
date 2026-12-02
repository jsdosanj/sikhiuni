// The explicit-consent step shown before enrolling in a course or programme, or
// joining a cohort (functions/api/_course-consent.js holds the server half).
// One plain sentence and a box that starts unticked; Continue stays disabled
// until the box is ticked. The wording MUST match ENROLMENT_CONSENT_TEXT on the
// server, which is what gets stored (a test checks the two are identical).

export const ENROLMENT_CONSENT_TEXT =
  'I agree that Sikhi University keeps a record that I am studying this, with my progress and results. I understand this can show my religious beliefs.';

/** Ask for consent. Resolves true only if the learner ticked the box and pressed Continue. */
export function askEnrolmentConsent(): Promise<boolean> {
  return new Promise((resolve) => {
    const prev = document.activeElement as HTMLElement | null;
    const ov = document.createElement('div');
    ov.className = 'fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4 print:hidden';
    ov.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="su-consent-title" class="glass-strong w-full max-w-md rounded-xl2 p-6 text-ink">
      <h2 id="su-consent-title" class="font-serif text-xl font-bold text-navy">Before you enrol</h2>
      <label class="mt-4 flex items-start gap-3 font-sans text-sm">
        <input type="checkbox" id="su-consent-box" class="mt-1 shrink-0" />
        <span id="su-consent-text"></span>
      </label>
      <p class="mt-3 font-sans text-xs text-muted">You can withdraw at any time by leaving the course, here or on your Profile page. <a class="underline" href="/legal#religious-belief">How we use this</a>.</p>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" id="su-consent-cancel" class="btn">Cancel</button>
        <button type="button" id="su-consent-ok" class="btn btn-primary disabled:cursor-not-allowed disabled:border-line disabled:bg-paper disabled:text-muted disabled:hover:brightness-100" disabled>Continue</button>
      </div>
    </div>`;
    (ov.querySelector('#su-consent-text') as HTMLElement).textContent = ENROLMENT_CONSENT_TEXT;
    document.body.appendChild(ov);
    const box = ov.querySelector('#su-consent-box') as HTMLInputElement;
    const ok = ov.querySelector('#su-consent-ok') as HTMLButtonElement;
    const done = (v: boolean) => { document.removeEventListener('keydown', onKey); ov.remove(); prev?.focus?.(); resolve(v); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') done(false); };
    box.addEventListener('change', () => { ok.disabled = !box.checked; });
    ok.addEventListener('click', () => done(box.checked));
    (ov.querySelector('#su-consent-cancel') as HTMLButtonElement).addEventListener('click', () => done(false));
    ov.addEventListener('click', (e) => { if (e.target === ov) done(false); });
    document.addEventListener('keydown', onKey);
    box.focus();
  });
}
