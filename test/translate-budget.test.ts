// Cost-abuse audit 2026-12-04 (row S1, C12): /api/translate runs paid Workers
// AI models for anyone, so uncached texts take units of a daily budget in D1
// before the model runs, per IP /64 and in total, and fail closed to English.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { onRequestPost, takeTranslateBudget } from '../functions/api/translate.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('migrations/0042_translate_budget.sql', 'utf8'));
  return {
    raw: db,
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...a: unknown[]) { args = a; return stmt; },
        async run() { const r = db.prepare(sql).run(...(args as any[])); return { meta: { changes: Number(r.changes) } }; },
      };
      return stmt;
    },
  };
}

const post = (env: any, texts: string[], ip = '203.0.113.5') => onRequestPost({
  request: new Request('https://sikhiuni.com/api/translate', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ lang: 'es', texts }) }),
  env,
} as any).then((r: Response) => r.json());

let run: ReturnType<typeof vi.fn>;
beforeEach(() => { run = vi.fn(async (_m: string, input: { text: string }) => ({ translated_text: `ES:${input.text}` })); });

describe('translate budget', () => {
  it('translates within the budget and returns English once it is spent', async () => {
    const env = { AI: { run }, DB: d1(), TRANSLATE_DAILY_BUDGET: '3' };
    expect((await post(env, ['a1', 'a2'])).translations).toEqual(['ES:a1', 'ES:a2']);
    const over = await post(env, ['b1', 'b2'], '198.51.100.9');
    expect(over.translations).toEqual(['b1', 'b2']);
    expect(over.resting).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('caps one IPv6 /64 however many addresses it uses', async () => {
    const env = { AI: { run }, DB: d1(), TRANSLATE_DAILY_BUDGET_PER_IP: '2' };
    await post(env, ['x1'], '2001:db8:1:2::1');
    await post(env, ['x2'], '2001:db8:1:2::2');
    const third = await post(env, ['x3'], '2001:db8:1:2::3');
    expect(third.translations).toEqual(['x3']);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('serves cached translations without touching the budget', async () => {
    const cache = new Map<string, string>();
    const env: any = { AI: { run }, DB: d1(), TRANSLATE_DAILY_BUDGET: '1', TRANSLATIONS: { get: async (k: string) => cache.get(k) ?? null, put: async (k: string, v: string) => { cache.set(k, v); } } };
    await post(env, ['hello']);
    env.TRANSLATE_DAILY_BUDGET = '0';
    expect((await post(env, ['hello'])).translations).toEqual(['ES:hello']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('fails closed without the meter, and honours the kill switch', async () => {
    expect((await post({ AI: { run } }, ['a'])).translations).toEqual(['a']);
    expect((await post({ AI: { run }, DB: d1(), TRANSLATE_DISABLED: '1' }, ['a'])).translations).toEqual(['a']);
    expect((await post({ AI: { run }, DB: { prepare: () => { throw new Error('down'); } } }, ['a'])).translations).toEqual(['a']);
    expect(run).not.toHaveBeenCalled();
  });

  it('takes nothing for a request with no uncached text', async () => {
    expect(await takeTranslateBudget({}, '1.2.3.4', 0)).toBe(true);
  });
});
