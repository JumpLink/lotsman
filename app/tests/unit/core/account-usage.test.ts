// What the usage sheet lists when an agent has several accounts (ADR 0056). Synthetic figures only.
import { describe, expect, it } from '@gjsify/unit';
import {
  NO_USAGE,
  accountChoices,
  allowanceLine,
  quotaFromRefusal,
  quotaFromStatus,
  quotaView,
  usageSections,
  usageView,
  type NewChatAgent,
  type QuotaReport,
} from '@lotsman/core';

const NOW = Date.parse('2026-10-01T12:00:00.000Z');
const HOUR = 3_600_000;
const AGENTS: NewChatAgent[] = [
  { id: 'claude', source: 'host', label: 'Claude Code' },
  { id: 'claude', source: 'host', label: 'Claude Code · Work', account: 'work' },
];
const meter = (meterId: string, usedPercent: number, hours: number) => ({
  meterId,
  usedPercent,
  status: 'ok',
  resetsAt: new Date(NOW + hours * HOUR).toISOString(),
});
const report = (agent: string, meters: object[], ago = 0, pools: object[] = []): QuotaReport =>
  quotaFromStatus(
    agent,
    {
      pools: [
        { poolId: 'plan', state: 'available', meters },
        { poolId: 'extra_usage', state: 'unavailable', meters: [] },
        ...pools,
      ],
    },
    NOW - ago,
  )!;
const choices = (account: string | undefined, ...reports: QuotaReport[]) =>
  accountChoices(AGENTS, { id: 'claude', ...(account ? { account } : {}) }, null, quotaView(reports, NOW));

const LIVE = usageView(
  {
    ...NO_USAGE,
    context: { used: 50_000, size: 200_000 },
    cost: { amount: 0.4, currency: 'USD' },
    limits: [{ id: 'five_hour', status: 'allowed', utilization: 0.11, resetsAt: NOW / 1000 + 3600 }],
  },
  new Date(NOW),
);
const sections = (accounts: ReturnType<typeof choices>) => usageSections(LIVE, accounts, new Date(NOW));

export default async () => {
  await describe('account-usage', async () => {
    await it('changes nothing for one account', () => {
      expect(sections([])).toStrictEqual([{ title: null, note: null, rows: LIVE.rows }]);
    });

    await it('lists every account after the chat’s own figures, the one it is on first', () => {
      const all = sections(
        choices(
          'work',
          report('claude', [meter('five_hour', 0, -1), meter('seven_day', 97, 20)], 30 * HOUR),
          report('claude@work', [meter('five_hour', 12.4, 2), meter('seven_day', 1, 90)]),
        ),
      );
      expect(all.map(({ title }) => title)).toStrictEqual([null, 'Claude Code · Work', 'Claude Code']);
      expect(all[0]!.rows.map(({ kind }) => kind)).toStrictEqual(['context', 'cost']);
      expect(all[1]!.note).toBe('This chat');
      expect(all[1]!.rows.map(({ label, value }) => [label, value])).toStrictEqual([
        ['5-hour limit', '12 % used'],
        ['Weekly limit', '1 % used'],
      ]);
      // Yesterday's figures say so, and a window that has reset since is no figure any more.
      expect(all[2]!.note!.startsWith('as of 30 Sep, ')).toBe(true);
      expect(all[2]!.rows.map(({ label, value, severity }) => [label, value, severity])).toStrictEqual([
        ['Weekly limit', '97 % used', 'warning'],
      ]);
    });

    await it('says that nothing is known, and takes what the window heard for the chat’s own', () => {
      const all = sections(choices(undefined));
      expect(all[1]!.rows.map(({ value }) => value)).toStrictEqual(['11 % used']);
      expect(all[2]!.rows.length).toBe(0);
      expect(all[2]!.note!.startsWith('Not known yet')).toBe(true);
    });

    await it('shows a refusal with its end', () => {
      const all = sections(choices(undefined, quotaFromRefusal('claude@work', null, 7200, NOW)));
      expect(all[2]!.rows.map(({ value, severity, level }) => [value, severity, level])).toStrictEqual([
        ['reached', 'error', null],
      ]);
    });

    await it('names the window nearest its end where an account is chosen', () => {
      const [first, second] = choices(
        undefined,
        report('claude', [meter('five_hour', 40, 2), meter('seven_day', 72, 90)], 0, [
          { poolId: 'seven_day_opus', state: 'available', meters: [meter('seven_day', 99, 90)] },
        ]),
      );
      expect(allowanceLine(first!)).toBe('Weekly limit: 72 % used');
      expect(allowanceLine(second!)).toBe('Allowance not known');
    });
  });
};
