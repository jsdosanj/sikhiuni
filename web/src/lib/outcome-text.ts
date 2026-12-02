// Course outcomes are rendered as text (audit S3, 2026-12-02). The catalogue's own
// outcomes mark Gurmukhi words with <span class="gur">; those spans are split out so
// the page can wrap their TEXT in a real element, and every other tag is dropped.
// Nothing here is ever passed to set:html.
export type OutcomePart = { gur: boolean; text: string };

const GUR_SPAN = /(<span class=["']gur["']>[\s\S]*?<\/span>)/;
const GUR_INNER = /^<span class=["']gur["']>([\s\S]*?)<\/span>$/;
const stripTags = (s: string) => s.replace(/<[^>]*(>|$)/g, '');

export function outcomeParts(outcome: string): OutcomePart[] {
  return String(outcome || '')
    .split(GUR_SPAN)
    .map((seg) => {
      const m = seg.match(GUR_INNER);
      return m ? { gur: true, text: stripTags(m[1]) } : { gur: false, text: stripTags(seg) };
    })
    .filter((p) => p.text);
}
