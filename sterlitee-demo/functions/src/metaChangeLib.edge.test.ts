import { describe, it, expect } from 'vitest';
import {
  toMinor, fromMinor, dailyEquivalent, evaluate, moneyText, auditEntry,
  DEFAULT_GUARDRAILS as G, type Guardrails, type EvalInput,
} from './metaChangeLib';

type Side = { daily?: unknown; status?: unknown };
const ev = (kind: string, before: Side, after: Side, actorRole = 'sales', g: Guardrails = G) =>
  evaluate(g, { kind, before, after, actorRole } as unknown as EvalInput);
const budget = (b: unknown, a: unknown, role = 'sales', g: Guardrails = G) =>
  ev('budget', { daily: b }, { daily: a }, role, g);
const WIDE = { ...G, hardMaxDailyBudget: 99999 };

describe('defaults', () => {
  it('match the agreed guardrails', () =>
    expect(G).toEqual({ approvalAbovePct: 20, approvalAboveRupees: 2000, hardMaxDailyBudget: 10000, publishAlwaysNeedsApproval: true, allowedRoles: [] }));
});

describe('evaluate: boundaries', () => {
  it('exactly 20% is ok', () => expect(budget(1000, 1200)).toBe('ok'));
  it('one paisa above 20% needs approval', () => expect(budget(1000, 1200.01)).toBe('approval'));
  it('exactly 20% on other bases is ok', () => {
    for (const b of [100, 1100, 3300, 7000, 8333]) expect(budget(b, b * 1.2)).not.toBe('admin-only');
  });
  it('exactly ₹2000 delta is ok', () => expect(budget(20000, 22000, 'sales', WIDE)).toBe('ok'));
  it('one paisa above ₹2000 needs approval', () => expect(budget(20000, 22000.01, 'sales', WIDE)).toBe('approval'));
  it('exactly hard max ₹10000 is not admin-only', () => expect(budget(9000, 10000)).toBe('ok'));
  it('one paisa above hard max is admin-only', () => expect(budget(9000, 10000.01)).toBe('admin-only'));
  it('admin one paisa above hard max is ok', () => expect(budget(9000, 10000.01, 'admin')).toBe('ok'));
  it('no-change budget is ok', () => expect(budget(5000, 5000)).toBe('ok'));
  it('decrease above hard max is still ok (lowering never blocked)', () => expect(budget(50000, 40000)).toBe('ok'));
});

describe('evaluate: money values fail closed for non-admin increases', () => {
  it('Infinity after is admin-only', () => expect(budget(1000, Infinity)).toBe('admin-only'));
  it('undefined before treated as 0 => approval', () => expect(budget(undefined, 500)).toBe('approval'));
  it('null before treated as 0 => approval', () => expect(budget(null, 500)).toBe('approval'));
  it('numeric string after is compared numerically', () => expect(budget(1000, '5000')).toBe('approval'));
  it('numeric string over hard max is admin-only', () => expect(budget(1000, '50000')).toBe('admin-only'));
  it('negative after is a decrease => ok', () => expect(budget(1000, -5)).toBe('ok'));
  // BUG: NaN comparisons are all false, so every check is skipped.
  it('NaN after must not be ok', () => expect(budget(1000, NaN)).not.toBe('ok'));
  it('NaN before must not be ok', () => expect(budget(NaN, 5000)).not.toBe('ok'));
  it('non-numeric string after must not be ok', () => expect(budget(1000, 'abc')).not.toBe('ok'));
  // BUG: negative before gives a negative pct, so a rise from -100 to 1500 passes.
  it('negative before must not approve a rise', () => expect(budget(-100, 1500)).not.toBe('ok'));
  it('-Infinity before needs approval (delta Infinity)', () => expect(budget(-Infinity, 500)).toBe('approval'));
  it('Infinity before reads as a decrease (documented)', () => expect(budget(Infinity, 5000)).toBe('ok'));
});

describe('evaluate: roles', () => {
  it.each(['Admin', 'ADMIN', ' admin', ''])('role %j is not admin (fails closed)', (role) =>
    expect(budget(1000, 5000, role)).toBe('approval'));
  it.each(['Admin', 'ADMIN', ''])('role %j over hard max is admin-only', (role) =>
    expect(budget(1000, 20000, role)).toBe('admin-only'));
  it('undefined role is not admin', () =>
    expect(ev('budget', { daily: 1000 }, { daily: 5000 }, undefined as never)).toBe('approval'));
});

describe('evaluate: kinds', () => {
  it('unknown kind with an increase needs approval', () => expect(ev('delete', { daily: 1000 }, { daily: 5000 })).toBe('approval'));
  // BUG: an unknown kind with no amounts falls to `delta <= 0` and returns ok.
  it('unknown kind with no amounts must not be ok', () => expect(ev('delete', {}, {})).not.toBe('ok'));
});

describe('evaluate: status changes', () => {
  it('ACTIVE -> ACTIVE is ok', () => expect(ev('status', { status: 'ACTIVE', daily: 5000 }, { status: 'ACTIVE', daily: 5000 })).toBe('ok'));
  it('PAUSED -> PAUSED is ok', () => expect(ev('status', { status: 'PAUSED', daily: 5000 }, { status: 'PAUSED', daily: 5000 })).toBe('ok'));
  it('pause with higher after budget is still ok', () => expect(ev('status', { status: 'ACTIVE', daily: 100 }, { status: 'PAUSED', daily: 50000 })).toBe('ok'));
  it('resume over hard max is admin-only', () => expect(ev('status', { status: 'PAUSED', daily: 20000 }, { status: 'ACTIVE', daily: 20000 })).toBe('admin-only'));
  it('lowercase paused -> paused is ok', () => expect(ev('status', { status: 'paused', daily: 5000 }, { status: 'paused', daily: 5000 })).toBe('ok'));
  // BUG: resume is matched case-sensitively, so a lowercase resume keeps beforeAmt and delta is 0.
  it('lowercase paused -> active resume must need approval', () =>
    expect(ev('status', { status: 'paused', daily: 1000 }, { status: 'active', daily: 2500 })).toBe('approval'));
  // BUG: Meta effective statuses (CAMPAIGN_PAUSED, ADSET_PAUSED) and an unknown before are not treated as resumes.
  it('CAMPAIGN_PAUSED -> ACTIVE must need approval', () =>
    expect(ev('status', { status: 'CAMPAIGN_PAUSED', daily: 1000 }, { status: 'ACTIVE', daily: 2500 })).toBe('approval'));
  it('unknown before status -> ACTIVE must need approval', () =>
    expect(ev('status', { daily: 1000 }, { status: 'ACTIVE', daily: 2500 })).toBe('approval'));
  // BUG: a resume with no daily amount is delta 0 => ok, so a resume of unknown spend passes.
  it('resume with unknown budget must not be ok', () =>
    expect(ev('status', { status: 'PAUSED' }, { status: 'ACTIVE' })).not.toBe('ok'));
});

describe('evaluate: combined changes', () => {
  it('status kind: decrease + resume counts the full new budget', () =>
    expect(ev('status', { status: 'PAUSED', daily: 2000 }, { status: 'ACTIVE', daily: 2500 })).toBe('approval'));
  // BUG: kind 'budget' ignores status, so a resume hidden in a budget decrease is ok.
  it('budget kind: decrease + resume must need approval', () =>
    expect(ev('budget', { status: 'PAUSED', daily: 2000 }, { status: 'ACTIVE', daily: 2500 })).toBe('approval'));
});

describe('evaluate: publish', () => {
  it('publish ignores a before amount (full budget)', () =>
    expect(ev('publish', { daily: 100000 }, { daily: 100 }, 'sales', { ...G, publishAlwaysNeedsApproval: false })).toBe('approval'));
  it('publish with zero budget, non-admin, flag on => approval', () => expect(ev('publish', {}, { daily: 0 })).toBe('approval'));
  it('publish with zero budget, admin => ok', () => expect(ev('publish', {}, {}, 'admin')).toBe('ok'));
  it('publish flag off, unknown budget => approval', () =>
    expect(ev('publish', {}, {}, 'sales', { ...G, publishAlwaysNeedsApproval: false })).toBe('approval'));
  it('publish with NaN budget and flag off is approval (pct Infinity)', () =>
    expect(ev('publish', {}, { daily: NaN }, 'sales', { ...G, publishAlwaysNeedsApproval: false })).toBe('approval'));
});

describe('evaluate: extreme guardrails', () => {
  const zero = { ...G, approvalAbovePct: 0, approvalAboveRupees: 0 };
  it('zero thresholds: any rise needs approval', () => expect(budget(1000, 1000.01, 'sales', zero)).toBe('approval'));
  it('zero thresholds: decrease still ok', () => expect(budget(1000, 999, 'sales', zero)).toBe('ok'));
  it('zero hard max: any rise is admin-only', () => expect(budget(0, 1, 'sales', { ...G, hardMaxDailyBudget: 0 })).toBe('admin-only'));
  it('negative thresholds: rise needs approval, decrease ok', () => {
    const neg = { ...G, approvalAbovePct: -5, approvalAboveRupees: -5, hardMaxDailyBudget: -1 };
    expect(budget(1000, 1001, 'sales', neg)).toBe('admin-only');
    expect(budget(1000, 999, 'sales', neg)).toBe('ok');
  });
  const noG = (b: number, a: number, actorRole: string) =>
    evaluate(undefined as never, { kind: 'budget', before: { daily: b }, after: { daily: a }, actorRole });
  it('missing guardrails: non-admin increase throws (does not return ok)', () =>
    expect(() => noG(1000, 5000, 'sales')).toThrow(TypeError));
  it('missing guardrails: decrease and admin still ok', () => {
    expect(noG(1000, 500, 'sales')).toBe('ok');
    expect(noG(1000, 5000, 'admin')).toBe('ok');
  });
  // BUG: a partial/corrupt guardrails doc (fields undefined or NaN) makes every comparison false.
  it('empty guardrails object must not approve a large rise', () =>
    expect(budget(1000, 50000, 'sales', {} as never)).not.toBe('ok'));
  it('NaN hard max must not approve a rise above default hard max', () =>
    expect(budget(9000, 10500, 'sales', { ...G, hardMaxDailyBudget: NaN })).not.toBe('ok'));
});

describe('dailyEquivalent edges', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  it('end in the past => whole budget', () => expect(dailyEquivalent(1000, 'lifetime_budget', now, new Date('2025-12-01T00:00:00Z'))).toBe(1000));
  it('end equal to now => whole budget', () => expect(dailyEquivalent(1000, 'lifetime_budget', now, new Date(now))).toBe(1000));
  it('fractional days floor (2.9 days => 2)', () =>
    expect(dailyEquivalent(1000, 'lifetime_budget', now, new Date(now.getTime() + 2.9 * 86400000))).toBe(500));
  it('exactly 1 day', () => expect(dailyEquivalent(1000, 'lifetime_budget', now, new Date('2026-01-02T00:00:00Z'))).toBe(1000));
  it('IST offsets (no DST) give whole days', () =>
    expect(dailyEquivalent(1000, 'lifetime_budget', new Date('2026-03-01T00:00:00+05:30'), new Date('2026-03-11T00:00:00+05:30'))).toBe(100));
  it('null end => whole budget', () => expect(dailyEquivalent(1000, 'lifetime_budget', now, null)).toBe(1000));
  it('daily ignores the end date', () => expect(dailyEquivalent(1000, 'daily_budget', now, new Date('2025-01-01'))).toBe(1000));
  // BUG: an Invalid Date end gives NaN days, so the daily-equivalent is NaN, which evaluate then treats as ok.
  it('invalid end date must not produce NaN', () =>
    expect(Number.isNaN(dailyEquivalent(1000, 'lifetime_budget', now, new Date('not a date')))).toBe(false));
});

describe('toMinor / fromMinor edges', () => {
  it('0.1 + 0.2 rupees => 30 paise', () => expect(toMinor(0.1 + 0.2)).toBe(30));
  it('round-trips 2-decimal values', () => {
    for (const r of [0.01, 0.07, 1.1, 19.99, 1234.56, 99999.99]) expect(fromMinor(toMinor(r))).toBe(r);
  });
  it('very large values stay integers up to safe range', () => {
    expect(toMinor(1e13)).toBe(1e15);
    expect(Number.isSafeInteger(toMinor(1e13))).toBe(true);
  });
  it('beyond safe range loses precision (documented)', () => expect(Number.isSafeInteger(toMinor(1e15))).toBe(false));
  it('NaN passes through as NaN', () => expect(toMinor(NaN)).toBeNaN());
  it('half-paisa float 1.005 rounds down (binary float, documented)', () => expect(toMinor(1.005)).toBe(100));
});

describe('moneyText edges', () => {
  it('huge number uses en-IN grouping', () =>
    expect(moneyText({ before: 0, after: 1e11, field: 'daily_budget' })).toContain('₹1,00,00,00,00,000'));
  it('lifetime suffix', () =>
    expect(moneyText({ before: 0, after: 100, field: 'lifetime_budget' })).toContain('(lifetime budget, shown per day)'));
  it('decrease says lowers', () => expect(moneyText({ before: 1, after: 0, field: 'daily_budget' })).toBe('This lowers spend.'));
  // BUG (wording): no change is reported as a decrease.
  it('0 -> 0 must not say it lowers spend', () =>
    expect(moneyText({ before: 0, after: 0, field: 'daily_budget' })).not.toBe('This lowers spend.'));
  // BUG: NaN is rendered as "₹NaN" in confirmation text.
  it('NaN must not render ₹NaN', () =>
    expect(moneyText({ before: 1000, after: NaN, field: 'daily_budget' })).not.toContain('NaN'));
});

describe('auditEntry edges', () => {
  const base = { by: 'u1', role: 'admin', source: 'user' as const, action: 'setBudget', result: 'ok' as const };
  const tok = 'EAAGm0PX4ZCpsBAKZB1234567890abc';

  it('redacts recursively in nested arrays and objects', () => {
    const e = auditEntry({ ...base, before: { a: [tok, { b: [`x ${tok} y`] }], n: 5, ok: true, nil: null } });
    expect(e.before).toEqual({ a: ['***', { b: ['x *** y'] }], n: 5, ok: true, nil: null });
  });
  it('redacts a token in the middle of longer text and in money text', () => {
    const e = auditEntry({ ...base, money: { dailyDelta: 1, currency: 'INR', text: `see ${tok}.` } });
    expect((e.money as { text: string }).text).toBe('see ***.');
  });
  it('redacts an access_token query param inside a URL', () => {
    const e = auditEntry({ ...base, error: `GET https://graph.facebook.com/v19.0/act_1?access_token=${tok}&x=1` });
    expect(e.error).toBe('GET https://graph.facebook.com/v19.0/act_1?access_token=***&x=1');
  });
  it('keeps a 20-char Firestore auto-id and numeric Meta ids', () => {
    const e = auditEntry({ ...base, changeId: 'aB3dE5gH7jK9mN1pQ3sT', objectId: '120210000000000001' });
    expect(e.changeId).toBe('aB3dE5gH7jK9mN1pQ3sT');
    expect(e.objectId).toBe('120210000000000001');
  });
  it('a 40-char id field is not redacted', () => {
    const id40 = 'aB3dE5gH7jK9mN1pQ3sTaB3dE5gH7jK9mN1pQ3sT';
    expect(auditEntry({ ...base, approvalId: id40 }).approvalId).toBe(id40);
  });
  it('DESIGN NOTE: a URL with a 40+ char path segment is partly redacted', () => {
    const e = auditEntry({ ...base, error: `https://x.test/${'a'.repeat(40)}/y` });
    expect(e.error).toBe('https://x.test/***/y');
  });
  it('a short EAA-prefixed word is kept, a long one is redacted', () => {
    expect(auditEntry({ ...base, objectName: 'EAAST' }).objectName).toBe('EAAST');
    expect(auditEntry({ ...base, objectName: 'EAAGm0PX4ZCpsBAK' }).objectName).toBe('***');
  });
  it('39 chars of [A-Za-z0-9_-] is kept, 40 is redacted', () => {
    expect(auditEntry({ ...base, error: 'a'.repeat(39) }).error).toBe('a'.repeat(39));
    expect(auditEntry({ ...base, error: 'a'.repeat(40) }).error).toBe('***');
  });
  it('does not mutate the input', () => {
    const input = { ...base, before: { a: [tok, { b: tok }] }, approvalId: undefined, at: new Date(0) };
    const snapshot = structuredClone(input);
    auditEntry(input);
    expect(input).toEqual(snapshot);
  });
  it('keeps Date values and the given at', () => {
    const at = new Date(0);
    const e = auditEntry({ ...base, at, after: { when: new Date(1) } });
    expect(e.at).toBe(at);
    expect((e.after as { when: Date }).when).toBeInstanceOf(Date);
  });
  it('nested undefined values are dropped (Firestore rejects them)', () => {
    const e = auditEntry({ ...base, before: { x: undefined } });
    expect('x' in (e.before as object)).toBe(false);
  });
  // BUG (low): object keys are not scrubbed, so a token used as a key leaks.
  it('redacts tokens used as object keys', () => {
    const e = auditEntry({ ...base, before: { [tok]: 1 } });
    expect(JSON.stringify(e)).not.toContain(tok);
  });
});

describe('evaluate: resume uses the rupee threshold only', () => {
  const resume = (daily: number, role = 'sales', kind = 'status') =>
    ev(kind, { status: 'PAUSED', daily }, { status: 'ACTIVE', daily }, role);
  it('a small resume is ok', () => expect(resume(500)).toBe('ok'));
  it('resume of exactly Rs 2,000 is ok', () => expect(resume(2000)).toBe('ok'));
  it('resume of Rs 2,000.01 needs approval', () => expect(resume(2000.01)).toBe('approval'));
  it('budget kind resume follows the same rule', () => {
    expect(resume(2000, 'sales', 'budget')).toBe('ok');
    expect(resume(2000.01, 'sales', 'budget')).toBe('approval');
  });
  it('resume over the hard max is still admin-only', () => expect(resume(10001)).toBe('admin-only'));
  it('resume with a non-finite budget needs approval', () =>
    expect(ev('status', { status: 'PAUSED' }, { status: 'ACTIVE', daily: Number.NaN })).toBe('approval'));
  it('publish keeps the always-approval flag and infinite pct', () => {
    expect(ev('publish', {}, { daily: 500 })).toBe('approval');
    expect(ev('publish', {}, { daily: 500 }, 'sales', { ...G, publishAlwaysNeedsApproval: false })).toBe('approval');
  });
});
