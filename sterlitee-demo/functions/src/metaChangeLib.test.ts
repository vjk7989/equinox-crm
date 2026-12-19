import { describe, it, expect, vi } from 'vitest';
import {
  toMinor, fromMinor, dailyEquivalent, evaluate, moneyText, auditEntry, writeAudit,
  DEFAULT_GUARDRAILS as G,
} from './metaChangeLib';

const budget = (b: number, a: number, role = 'sales') =>
  evaluate(G, { kind: 'budget', before: { daily: b }, after: { daily: a }, actorRole: role });

describe('minor units', () => {
  it('converts both ways', () => {
    expect(toMinor(1500)).toBe(150000);
    expect(toMinor(12.34)).toBe(1234);
    expect(toMinor(5, 1)).toBe(5);
    expect(fromMinor(150000)).toBe(1500);
    expect(fromMinor(7, 1)).toBe(7);
  });
});

describe('dailyEquivalent', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  it('daily as-is', () => expect(dailyEquivalent(500, 'daily_budget', now, new Date('2026-01-10'))).toBe(500));
  it('lifetime over whole days', () =>
    expect(dailyEquivalent(1000, 'lifetime_budget', now, new Date('2026-01-11T12:00:00Z'))).toBe(100));
  it('lifetime no end = 1 day', () => expect(dailyEquivalent(1000, 'lifetime_budget', now)).toBe(1000));
  it('lifetime ending within a day = 1 day', () =>
    expect(dailyEquivalent(1000, 'lifetime_budget', now, new Date('2026-01-01T05:00:00Z'))).toBe(1000));
});

describe('evaluate', () => {
  it('decrease ok', () => expect(budget(1000, 500)).toBe('ok'));
  it('pause ok', () =>
    expect(evaluate(G, { kind: 'status', before: { status: 'ACTIVE', daily: 5000 }, after: { status: 'PAUSED', daily: 5000 }, actorRole: 'sales' })).toBe('ok'));
  it('small rise ok', () => expect(budget(1000, 1100)).toBe('ok'));
  it('pct over threshold needs approval', () => expect(budget(1000, 1300)).toBe('approval'));
  it('rupee delta over threshold needs approval', () => expect(evaluate({ ...G, hardMaxDailyBudget: 99999 }, { kind: 'budget', before: { daily: 20000 }, after: { daily: 22500 }, actorRole: 'sales' })).toBe('approval'));
  it('before 0 is infinite pct', () => expect(budget(0, 100)).toBe('approval'));
  it('over hard max is admin-only for non-admin', () => expect(budget(9500, 10500)).toBe('admin-only'));
  it('admin ok even above hard max and thresholds', () => expect(budget(1000, 20000, 'admin')).toBe('ok'));
  it('resume counts full budget', () =>
    expect(evaluate(G, { kind: 'status', before: { status: 'PAUSED', daily: 2500 }, after: { status: 'ACTIVE', daily: 2500 }, actorRole: 'sales' })).toBe('approval'));
  it('admin resume ok', () =>
    expect(evaluate(G, { kind: 'status', before: { status: 'PAUSED', daily: 1000 }, after: { status: 'ACTIVE', daily: 1000 }, actorRole: 'admin' })).toBe('ok'));
  it('publish needs approval for non-admin', () =>
    expect(evaluate(G, { kind: 'publish', before: {}, after: { daily: 100 }, actorRole: 'sales' })).toBe('approval'));
  it('admin publish is ok', () =>
    expect(evaluate(G, { kind: 'publish', before: {}, after: { daily: 100 }, actorRole: 'admin' })).toBe('ok'));
  it('publish over hard max is admin-only', () =>
    expect(evaluate(G, { kind: 'publish', before: {}, after: { daily: 20000 }, actorRole: 'sales' })).toBe('admin-only'));
  it('publish without always flag still checks delta', () => {
    const g = { ...G, publishAlwaysNeedsApproval: false };
    expect(evaluate(g, { kind: 'publish', before: {}, after: { daily: 100 }, actorRole: 'sales' })).toBe('approval');
  });
});

describe('moneyText', () => {
  it('rise', () =>
    expect(moneyText({ before: 1000, after: 2500, field: 'daily_budget' })).toBe(
      'Daily spend can rise by up to ₹1,500 (from ₹1,000 to ₹2,500). Meta may spend up to 1.75× the daily budget on a single day.'));
  it('en-IN grouping', () => expect(moneyText({ before: 100000, after: 250000, field: 'daily_budget' })).toContain('₹1,50,000'));
  it('decrease', () => expect(moneyText({ before: 2000, after: 1000, field: 'daily_budget' })).toBe('This lowers spend.'));
});

describe('audit', () => {
  const base = { by: 'u1', role: 'admin', source: 'user' as const, action: 'setBudget', result: 'ok' as const };
  it('redacts tokens, keeps normal text', () => {
    const e = auditEntry({
      ...base,
      objectName: 'Spring sale',
      error: 'bad token EAAGm0PX4ZCpsBAKZB1234567890',
      before: { t: 'EAAabc1234567', k: 'a'.repeat(40) },
    });
    expect(e.objectName).toBe('Spring sale');
    expect(e.error).toBe('bad token ***');
    expect(e.before).toEqual({ t: '***', k: '***' });
    expect(e.at).toBeInstanceOf(Date);
    expect('approvalId' in e).toBe(false);
  });
  it('writeAudit adds to meta_audit', async () => {
    const add = vi.fn().mockResolvedValue({});
    const collection = vi.fn().mockReturnValue({ add });
    const e = auditEntry(base);
    await writeAudit({ collection } as never, e);
    expect(collection).toHaveBeenCalledWith('meta_audit');
    expect(add).toHaveBeenCalledWith(e);
  });
});
