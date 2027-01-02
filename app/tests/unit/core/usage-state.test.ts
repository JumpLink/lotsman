/**
 * `core/usage-state.ts` — the usage indicator: context left, rate limits, cost (ADR 0017).
 *
 * The update shapes are the two agents' own, read from their code (claude-agent-acp 0.114,
 * opencode 2.4); the values are synthetic.
 */
import { describe, expect, it } from '@gjsify/unit';

import {
  CLAUDE_RATE_LIMIT_KEY,
  foldLimits,
  foldUsage,
  LimitMemory,
  NO_USAGE,
  resetPhrase,
  shortCost,
  shortTokens,
  usageView,
  type UsageState,
} from '@lotsman/core';

/** Local times, because the reset is shown on the person's own clock. */
const NOW = new Date(2026, 11, 7, 3, 0);
const SEVEN = Math.floor(new Date(2026, 11, 7, 7, 0).getTime() / 1000);
const IN_THREE_DAYS = Math.floor(new Date(2026, 11, 10, 3, 0).getTime() / 1000);

function rateLimit(info: Record<string, unknown>): Record<string, unknown> {
  return {
    sessionUpdate: 'usage_update',
    used: 80_000,
    size: 200_000,
    _meta: { [CLAUDE_RATE_LIMIT_KEY]: info },
  };
}

/** Both folds, as a chat combines them: the session's own usage and its agent's limits. */
function fold(...updates: Record<string, unknown>[]): UsageState {
  return updates.reduce<UsageState>((state, update) => {
    // In turn: `foldLimits` hands back what it was given when the update has no limit.
    const withUsage = { ...state, ...foldUsage(state, update) };
    return { ...withUsage, ...foldLimits(withUsage, update) };
  }, NO_USAGE);
}

export default async function usageState(): Promise<void> {
  await describe('usage-state — folding updates', async () => {
    await it('takes the schema fields: context and cost (opencode sends only these)', async () => {
      const state = fold({ used: 76_000, size: 200_000, cost: { amount: 0.4213, currency: 'USD' } });
      expect(usageView(state, new Date(0)).contextUsed).toBe(76_000);
      expect(state.context).toStrictEqual({ used: 76_000, size: 200_000 });
      expect(state.cost).toStrictEqual({ amount: 0.4213, currency: 'USD' });
      expect(state.limits.length).toBe(0);
    });

    await it('keeps a rate limit when the next update does not repeat it', async () => {
      // claude-agent-acp's `_meta` patches what the client holds: the streamed context updates that
      // follow a limit carry no `_claude/rateLimit`, and must not erase it.
      const state = fold(
        rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: SEVEN }),
        { used: 90_000, size: 200_000 },
        { used: 95_000, size: 200_000, cost: { amount: 1, currency: 'USD' } },
      );
      expect(state.context?.used).toBe(95_000);
      expect(state.limits).toStrictEqual([
        { id: 'five_hour', status: 'allowed', utilization: 0.4, resetsAt: SEVEN },
      ]);
    });

    await it('replaces a window by its id and keeps the others', async () => {
      const state = fold(
        rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: SEVEN }),
        rateLimit({
          status: 'allowed',
          rateLimitType: 'seven_day',
          utilization: 0.2,
          resetsAt: IN_THREE_DAYS,
        }),
        rateLimit({ status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.85 }),
      );
      expect(
        state.limits.map((limit) => [limit.id, limit.status, limit.utilization, limit.resetsAt]),
      ).toStrictEqual([
        ['five_hour', 'warning', 0.85, SEVEN],
        ['seven_day', 'allowed', 0.2, IN_THREE_DAYS],
      ]);
      expect(state.status).toBe('warning');
    });

    await it('reads every window of `unifiedWindows` when the agent sends it', async () => {
      const state = fold(
        rateLimit({
          status: 'allowed',
          unifiedWindows: {
            five_hour: { utilization: 0.1, resetsAt: SEVEN, status: 'allowed' },
            seven_day: { utilization: 0.5, resetsAt: IN_THREE_DAYS },
          },
        }),
      );
      expect(state.limits.map((limit) => limit.id)).toStrictEqual(['five_hour', 'seven_day']);
    });

    await it('skips anything malformed and never throws (guardrail 4)', async () => {
      const state = fold(
        { used: 'many', size: 200_000 },
        { used: 10, size: 0 },
        { cost: { amount: Number.NaN, currency: 'USD' } },
        { _meta: { [CLAUDE_RATE_LIMIT_KEY]: 'not an object' } },
        { _meta: { [CLAUDE_RATE_LIMIT_KEY]: { status: 'sideways', utilization: -1 } } },
        { _meta: null },
      );
      expect(state).toStrictEqual(NO_USAGE);
    });

    await it('returns the same state for an update that changes nothing, so no redraw follows', async () => {
      const once = foldUsage(NO_USAGE, { used: 10, size: 100 });
      expect(foldUsage(once, { used: 10, size: 100 })).toBe(once);
      expect(foldLimits(NO_USAGE, { used: 10, size: 100 })).toBe(NO_USAGE);
    });

    await it("shares an agent's limits through the window's memory, and tells only of a change", async () => {
      // Each chat runs its own process (ADR 0015); a refusal heard in one holds in all on that agent.
      const memory = new LimitMemory();
      const heard: string[] = [];
      const stop = memory.subscribe((agent) => heard.push(agent));
      const refused = rateLimit({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1 });
      memory.take('claude', refused);
      memory.take('claude', refused);
      memory.take('claude', { used: 1, size: 100 });
      expect(heard).toStrictEqual(['claude']);
      expect(memory.recall('claude').status).toBe('rejected');
      expect(memory.recall('opencode').limits.length).toBe(0);
      memory.forget('claude');
      expect(memory.recall('claude').status).toBe(null);
      expect(heard).toStrictEqual(['claude', 'claude']);
      stop();
      memory.take('claude', refused);
      expect(heard.length).toBe(2);
    });
  });

  await describe('usage-state — the view', async () => {
    await it('is hidden until the agent reported anything', async () => {
      expect(usageView(NO_USAGE, NOW).visible).toBe(false);
    });

    await it('says how much context is free, rounded down', async () => {
      const view = usageView(fold({ used: 76_500, size: 200_000 }), NOW);
      expect(view.visible).toBe(true);
      expect(view.context).toBe('61 % free');
      expect(view.contextFree).toBe(0.6175);
      expect(view.rows[0]?.value).toBe('124k of 200k free');
      expect(view.severity).toBe('normal');
      expect(view.limit).toBe(null);
      expect(view.cost).toBe(null);
    });

    await it('warns when little context is left', async () => {
      const view = usageView(fold({ used: 170_000, size: 200_000 }), NOW);
      expect(view.contextSeverity).toBe('warning');
      expect(view.severity).toBe('warning');
    });

    await it('shows opencode as context and cost, with no limit', async () => {
      const view = usageView(
        fold({ used: 50_000, size: 400_000, cost: { amount: 0.0014, currency: 'USD' } }),
        NOW,
      );
      expect(view.limit).toBe(null);
      expect(view.cost).toBe('<0.01 USD');
      expect(view.rows.map((row) => row.label)).toStrictEqual(['Context', 'Session cost']);
    });

    await it('heads with the fullest limit, its share and when it resets', async () => {
      const view = usageView(
        fold(
          rateLimit({
            status: 'allowed',
            rateLimitType: 'seven_day',
            utilization: 0.2,
            resetsAt: IN_THREE_DAYS,
          }),
          rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: SEVEN }),
        ),
        NOW,
      );
      expect(view.limit).toBe('5 h: 40 %, resets 07:00');
      expect(view.limitSeverity).toBe('normal');
      const weekly = view.rows.find((row) => row.label === 'Weekly limit');
      expect(weekly?.value).toBe('20 % used');
      expect(weekly?.detail).toBe('resets in 3 days');
    });

    await it('warns past a threshold the agent named, or at high utilization', async () => {
      const named = usageView(
        fold(
          rateLimit({
            status: 'allowed_warning',
            rateLimitType: 'five_hour',
            utilization: 0.5,
            resetsAt: SEVEN,
          }),
        ),
        NOW,
      );
      expect(named.limitSeverity).toBe('warning');
      const high = usageView(
        fold(
          rateLimit({
            status: 'allowed',
            rateLimitType: 'seven_day',
            utilization: 0.9,
            resetsAt: IN_THREE_DAYS,
          }),
        ),
        NOW,
      );
      expect(high.limitSeverity).toBe('warning');
      expect(high.severity).toBe('warning');
    });

    await it('is an error when requests are refused', async () => {
      const view = usageView(
        fold(rateLimit({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: SEVEN })),
        NOW,
      );
      expect(view.limitSeverity).toBe('error');
      expect(view.severity).toBe('error');
      expect(view.limit).toBe('5 h: 100 %, resets 07:00');
    });

    await it('is an error when the limit is reached and extra usage is out of credits', async () => {
      const view = usageView(
        fold(
          rateLimit({
            status: 'rejected',
            rateLimitType: 'five_hour',
            resetsAt: SEVEN,
            overageStatus: 'rejected',
            overageDisabledReason: 'out_of_credits',
            isUsingOverage: false,
          }),
        ),
        NOW,
      );
      expect(view.severity).toBe('error');
      expect(view.limit).toBe('5 h: reached, resets 07:00');
      const extra = view.rows.find((row) => row.label === 'Extra usage');
      expect(extra?.value).toBe('out of credits');
      expect(extra?.severity).toBe('error');
    });

    await it('does not alarm about extra usage that is off while the limits allow requests', async () => {
      const view = usageView(
        fold(
          rateLimit({
            status: 'allowed',
            rateLimitType: 'five_hour',
            utilization: 0.1,
            overageDisabledReason: 'out_of_credits',
          }),
        ),
        NOW,
      );
      expect(view.severity).toBe('normal');
    });

    await it('is no longer an error once the refused window has reset', async () => {
      const view = usageView(
        fold(rateLimit({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: SEVEN })),
        new Date(2026, 11, 7, 8, 0),
      );
      expect(view.severity).toBe('normal');
    });

    await it('says when it goes stale: the next reset still ahead', async () => {
      const view = usageView(
        fold(
          rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: SEVEN }),
          rateLimit({
            status: 'allowed',
            rateLimitType: 'seven_day',
            utilization: 0.2,
            resetsAt: IN_THREE_DAYS,
          }),
        ),
        NOW,
      );
      expect(view.refreshAt).toBe(SEVEN * 1000);
      expect(usageView(fold({ used: 1, size: 100 }), NOW).refreshAt).toBe(null);
    });

    await it('leaves out a window whose reset time has passed', async () => {
      const view = usageView(
        fold(rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.9, resetsAt: SEVEN })),
        new Date(2026, 11, 7, 8, 0),
      );
      expect(view.limit).toBe(null);
      expect(view.rows.some((row) => row.label === '5-hour limit')).toBe(false);
    });

    await it('describes the whole indicator in one sentence', async () => {
      const view = usageView(
        fold(
          rateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: SEVEN }),
          { used: 80_000, size: 200_000, cost: { amount: 0.5, currency: 'USD' } },
        ),
        NOW,
      );
      expect(view.description).toBe('context 60 % free, 5 h: 40 %, resets 07:00, 0.50 USD');
    });
  });

  await describe('usage-state — numbers at a glance', async () => {
    await it('shortens token counts', async () => {
      expect(shortTokens(950)).toBe('950');
      expect(shortTokens(8_500)).toBe('8.5k');
      expect(shortTokens(9_000)).toBe('9k');
      expect(shortTokens(124_400)).toBe('124k');
      expect(shortTokens(1_000_000)).toBe('1M');
      expect(shortTokens(1_250_000)).toBe('1.3M');
    });

    await it('rounds a cost to cents, and says when it is below one', async () => {
      expect(shortCost({ amount: 0.4213, currency: 'USD' })).toBe('0.42 USD');
      expect(shortCost({ amount: 0, currency: 'USD' })).toBe('0.00 USD');
      expect(shortCost({ amount: 0.001, currency: 'USD' })).toBe('<0.01 USD');
      expect(shortCost({ amount: 3, currency: '' })).toBe('3.00');
    });

    await it('says a reset within a day as a clock time, a later one in days', async () => {
      expect(resetPhrase(SEVEN, NOW)).toBe('resets 07:00');
      expect(resetPhrase(IN_THREE_DAYS, NOW)).toBe('resets in 3 days');
    });
  });
}
