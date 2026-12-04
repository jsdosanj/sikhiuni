// Asks a teacher, reviewer or administrator why they are hiding or sending back
// something a person wrote. The ground (reason category) is required; the note is
// optional. The answer goes to the server, which sends the person a statement of
// reasons (functions/api/_moderation.js). The categories match GROUNDS there.
//
// Resolves to { ground, reason }, or null if the dialog was cancelled. With `choices`
// (e.g. which profile fields to clear) it also asks for at least one of them and
// returns the chosen values as `choices`.

export type ModerationReason = { ground: 'terms' | 'illegal'; reason: string; choices?: string[] };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export function askModerationReason(opts: { title: string; termsLabel?: string; illegalLabel?: string; notePrompt?: string; confirmLabel?: string; choices?: { value: string; label: string }[]; choicesLegend?: string }): Promise<ModerationReason | null> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'rounded-xl2 border border-line bg-surface p-5 text-ink max-w-md w-[92vw]';
    dlg.setAttribute('aria-labelledby', 'mr-title');
    dlg.innerHTML = `<form method="dialog" class="grid gap-3 font-sans text-sm">
      <h2 id="mr-title" class="text-lg font-bold text-navy">${esc(opts.title)}</h2>
      ${opts.choices ? `<fieldset class="grid gap-2"><legend class="font-semibold">${esc(opts.choicesLegend || 'Choose at least one')}</legend>
        ${opts.choices.map((c) => `<label class="flex items-start gap-2"><input type="checkbox" name="mr-choice" value="${esc(c.value)}" /> <span>${esc(c.label)}</span></label>`).join('')}
      </fieldset>` : ''}
      <fieldset class="grid gap-2"><legend class="font-semibold">Reason category (required)</legend>
        <label class="flex items-start gap-2"><input type="radio" name="mr-ground" value="terms" required /> <span>${esc(opts.termsLabel || 'It breaks our Terms of Service')}</span></label>
        <label class="flex items-start gap-2"><input type="radio" name="mr-ground" value="illegal" /> <span>${esc(opts.illegalLabel || 'It may be unlawful content')}</span></label>
      </fieldset>
      <label class="grid gap-1"><span class="font-semibold">${esc(opts.notePrompt || 'Note to the author (optional)')}</span>
        <textarea name="mr-note" rows="3" maxlength="1000" class="w-full rounded-[3px] border border-line bg-paper px-3 py-2"></textarea></label>
      <p class="text-xs text-muted">The author is told what was decided, this reason and how to appeal. They are not told who reported it.</p>
      <p data-mr-err class="text-xs text-danger" aria-live="polite"></p>
      <div class="flex justify-end gap-2"><button type="button" class="btn" data-mr-cancel>Cancel</button><button type="submit" class="btn btn-primary">${esc(opts.confirmLabel || 'Confirm')}</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector('form') as HTMLFormElement;
    let result: ModerationReason | null = null;
    const done = () => { dlg.remove(); resolve(result); };
    (dlg.querySelector('[data-mr-cancel]') as HTMLButtonElement).addEventListener('click', () => dlg.close());
    form.addEventListener('submit', (e) => {
      const ground = (form.querySelector('input[name="mr-ground"]:checked') as HTMLInputElement | null)?.value;
      const choices = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="mr-choice"]:checked')).map((i) => i.value);
      if (opts.choices && !choices.length) { e.preventDefault(); (dlg.querySelector('[data-mr-err]') as HTMLElement).textContent = 'Choose at least one.'; return; }
      if (ground !== 'terms' && ground !== 'illegal') { e.preventDefault(); (dlg.querySelector('[data-mr-err]') as HTMLElement).textContent = 'Choose a reason category.'; return; }
      result = { ground, reason: (form.querySelector('textarea[name="mr-note"]') as HTMLTextAreaElement).value.trim(), ...(opts.choices ? { choices } : {}) };
    });
    dlg.addEventListener('close', done, { once: true });
    dlg.showModal();
  });
}
