// The in-app "Report" dialog used on group board posts, peer reviews, direct messages
// and teacher profiles. It asks what is wrong (a reason category, required) and for an
// optional note, and resolves to { category, details }, or null if cancelled. The
// page then sends it to /api/report (or /api/messages for a direct message) and shows
// the server's confirmation.
//
// REPORT_REASONS must match functions/api/report.js REPORT_REASONS (keys and labels);
// test/report-dialog.test.ts checks that they do.

export const REPORT_REASONS: [string, string][] = [
  ['illegal', 'Illegal content'],
  ['harassment', 'Harassment or bullying'],
  ['hate', 'Hate'],
  ['sexual_or_grooming', 'Sexual content or a grooming concern'],
  ['spam', 'Spam'],
  ['self_harm', 'Self-harm'],
  ['other', 'Something else'],
];

export type ReportChoice = { category: string; details: string };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

export function askReport(opts: { title: string }): Promise<ReportChoice | null> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'rounded-xl2 border border-line bg-surface p-5 text-ink max-w-md w-[92vw]';
    dlg.setAttribute('aria-labelledby', 'rp-title');
    dlg.innerHTML = `<form method="dialog" class="grid gap-3 font-sans text-sm">
      <h2 id="rp-title" class="text-lg font-bold text-navy">${esc(opts.title)}</h2>
      <fieldset class="grid gap-1.5"><legend class="font-semibold">What is wrong? (required)</legend>
        ${REPORT_REASONS.map(([v, l], i) => `<label class="flex items-start gap-2"><input type="radio" name="rp-cat" value="${v}" ${i === 0 ? 'required' : ''} /> <span>${esc(l)}</span></label>`).join('')}
      </fieldset>
      <label class="grid gap-1"><span class="font-semibold">Anything our moderators should know (optional)</span>
        <textarea name="rp-note" rows="3" maxlength="1000" class="w-full rounded-[3px] border border-line bg-paper px-3 py-2"></textarea></label>
      <p class="text-xs text-muted">A person on our moderation team will look at this. They can see that you sent it; the person you report is not told who you are. If someone is in immediate danger, contact the police first.</p>
      <p data-rp-err class="text-xs text-danger" aria-live="polite"></p>
      <div class="flex justify-end gap-2"><button type="button" class="btn" data-rp-cancel>Cancel</button><button type="submit" class="btn btn-primary">Send report</button></div>
    </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector('form') as HTMLFormElement;
    let result: ReportChoice | null = null;
    (dlg.querySelector('[data-rp-cancel]') as HTMLButtonElement).addEventListener('click', () => dlg.close());
    form.addEventListener('submit', (e) => {
      const category = (form.querySelector('input[name="rp-cat"]:checked') as HTMLInputElement | null)?.value;
      if (!category) { e.preventDefault(); (dlg.querySelector('[data-rp-err]') as HTMLElement).textContent = 'Choose what is wrong.'; return; }
      result = { category, details: (form.querySelector('textarea[name="rp-note"]') as HTMLTextAreaElement).value.trim() };
    });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); }, { once: true });
    dlg.showModal();
  });
}

/**
 * Ask, send and report back on the button itself. `send` posts the choice and returns
 * { ok, status, d } in the shape the pages' api() helpers already use.
 */
export async function reportFromButton(btn: HTMLButtonElement, title: string, send: (c: ReportChoice) => Promise<{ ok: boolean; status: number; d: any }>) {
  const choice = await askReport({ title });
  if (!choice) return;
  btn.disabled = true;
  const r = await send(choice);
  if (r.ok) { btn.textContent = (r.d && r.d.already) ? 'Already reported' : 'Reported, thank you'; btn.title = (r.d && r.d.message) || ''; }
  else { btn.disabled = false; btn.textContent = 'Report'; }
  if (r.ok && r.d && r.d.message) announce(r.d.message);
  else if (!r.ok) announce(r.status === 429 ? ((r.d && r.d.error) || 'Too many reports. Please try again later.') : (r.d && r.d.error) || 'Your report could not be sent. Please try again, or use the report form at /contact?topic=report.');
}

function announce(text: string) {
  const w = window as any;
  if (typeof w.suToast === 'function') { w.suToast(text); return; }
  alert(text);
}
