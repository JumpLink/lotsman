import { describe, expect, it } from '@gjsify/unit';

import {
  LOCAL_PRINCIPAL,
  appendTurns,
  byRecency,
  defaultLabelOf,
  forPrincipal,
  isMoved,
  isPromptTitle,
  labelOf,
  needsNaming,
  newSession,
  withMovedTo,
  withNaming,
  type SessionRecord,
  type TranscriptEntry,
  withUserTitle,
  archivedIds,
  archivedMark,
  isFavourite,
  treeOf,
  withArchived,
  withFavourite,
  withoutArchived,
  withTouched,
  type ArchiveNode,
} from '@lotsman/session';

const AT = '2026-09-30T10:00:00.000Z';

export default async () => {
  await describe('newSession — defaults', async () => {
    await it('fills principal, boundTo, reattach, turns and matching timestamps', async () => {
      const record = newSession({ id: 'ses_1', agent: 'opencode', cwd: '/tmp', at: AT });
      expect(record.principal).toBe(LOCAL_PRINCIPAL);
      expect(record.boundTo).toBe(null);
      expect(record.reattach).toBe(null);
      expect(record.turns).toStrictEqual([]);
      expect(record.createdAt).toBe(AT);
      expect(record.updatedAt).toBe(AT);
      expect(record.createdAt).toBe(record.updatedAt);
      expect(record.title).toBe(null);
    });

    await it('takes an explicit principal, boundTo, title and reattach', async () => {
      const record = newSession({
        id: 'ses_1',
        agent: 'opencode',
        cwd: '/tmp',
        at: AT,
        principal: 'pascal',
        boundTo: 'curlew:chat-1',
        title: 'Fix the parser',
        reattach: 'resume',
      });
      expect(record.principal).toBe('pascal');
      expect(record.boundTo).toBe('curlew:chat-1');
      expect(record.title).toBe('Fix the parser');
      expect(record.reattach).toBe('resume');
    });
  });

  await describe('newSession — agentSource', async () => {
    await it('records the source when given', async () => {
      const record = newSession({
        id: 'ses_1',
        agent: 'opencode',
        agentSource: 'bundled',
        cwd: '/tmp',
        at: AT,
      });
      expect(record.agentSource).toBe('bundled');
    });

    await it('leaves the key off when not given, as older records had it', async () => {
      const record = newSession({ id: 'ses_1', agent: 'opencode', cwd: '/tmp', at: AT });
      expect('agentSource' in record).toBe(false);
    });
  });

  await describe('appendTurns — immutable', async () => {
    await it('returns a new record and does not mutate the original', async () => {
      const record = newSession({ id: 'ses_1', agent: 'opencode', cwd: '/tmp', at: AT });
      const entries: TranscriptEntry[] = [{ kind: 'agent', text: 'hi', at: '2026-09-30T10:05:00.000Z' }];
      const next = appendTurns(record, entries);
      expect(next).not.toBe(record);
      expect(record.turns).toStrictEqual([]);
      expect(next.turns).toStrictEqual(entries);
    });

    await it('updatedAt comes from the last entry, not the clock', async () => {
      const record = newSession({ id: 'ses_1', agent: 'opencode', cwd: '/tmp', at: AT });
      const entries: TranscriptEntry[] = [
        { kind: 'user', text: 'go', at: '2026-09-30T10:01:00.000Z' },
        { kind: 'agent', text: 'done', at: '2026-09-30T10:02:00.000Z' },
      ];
      const next = appendTurns(record, entries);
      expect(next.updatedAt).toBe('2026-09-30T10:02:00.000Z');
    });

    await it('an empty array returns the SAME object, not a copy', async () => {
      const record = newSession({ id: 'ses_1', agent: 'opencode', cwd: '/tmp', at: AT });
      expect(appendTurns(record, [])).toBe(record);
    });
  });

  await describe('byRecency — newest first on ISO strings', async () => {
    await it('sorts descending by updatedAt', async () => {
      const older: SessionRecord = {
        ...newSession({ id: 'a', agent: 'x', cwd: '/tmp', at: AT }),
        updatedAt: '2026-09-01T00:00:00.000Z',
      };
      const newer: SessionRecord = {
        ...newSession({ id: 'b', agent: 'x', cwd: '/tmp', at: AT }),
        updatedAt: '2026-09-29T00:00:00.000Z',
      };
      expect([older, newer].sort(byRecency).map((r) => r.id)).toStrictEqual(['b', 'a']);
    });
  });

  await describe('forPrincipal — filters', async () => {
    await it('keeps only the records for the given principal', async () => {
      const mine = newSession({ id: 'a', agent: 'x', cwd: '/tmp', at: AT, principal: 'pascal' });
      const other = newSession({ id: 'b', agent: 'x', cwd: '/tmp', at: AT, principal: 'someone-else' });
      expect(forPrincipal([mine, other], 'pascal').map((r) => r.id)).toStrictEqual(['a']);
    });
  });

  await describe('naming a session its agent did not name (ADR 0039)', async () => {
    const PROMPT =
      'Ich habe in der letzten Session diesen Fehler gehabt, kannst du dir das ansehen und beheben?';
    const piLike = () =>
      appendTurns(
        newSession({ id: 'ses_n', agent: 'pi', cwd: '/tmp', at: AT, title: `${PROMPT.slice(0, 72)}…` }),
        [
          { kind: 'user', text: PROMPT, at: AT },
          // pi-acp: the prompt's first 80 characters, as its "title".
          { kind: 'agent', text: 'Sicher.', at: AT, agentTitle: PROMPT.slice(0, 80) },
        ],
      );

    await it("tells a title that is only the prompt's start from a real one", async () => {
      expect(isPromptTitle(piLike())).toBe(true);
      const real = appendTurns(piLike(), [{ kind: 'agent', text: '', at: AT, agentTitle: 'Fix the crash' }]);
      expect(isPromptTitle(real)).toBe(false);
      expect(isPromptTitle(newSession({ id: 'x', agent: 'pi', cwd: '/tmp', at: AT }))).toBe(false);
    });

    await it('a short prompt does not make a real title that starts with it a prompt title', async () => {
      const short = appendTurns(newSession({ id: 'y', agent: 'pi', cwd: '/tmp', at: AT, title: 'fix' }), [
        { kind: 'user', text: 'fix', at: AT },
        { kind: 'agent', text: 'Done.', at: AT, agentTitle: 'Fix login redirect' },
      ]);
      expect(isPromptTitle(short)).toBe(false);
      expect(needsNaming(short)).toBe(false);
      expect(labelOf(short)).toBe('Fix login redirect');
    });

    await it("pi's 80-character cut is a prompt title also against the record's shorter cut alone", async () => {
      const prompt =
        'Bitte prüfe, warum der Build auf dem Telefon fehlschlägt, und behebe es danach gründlich und sauber.';
      const cut = `${prompt.slice(0, 72)}…`;
      const noTurns = appendTurns(newSession({ id: 'z', agent: 'pi', cwd: '/tmp', at: AT, title: cut }), [
        { kind: 'agent', text: 'Ok', at: AT, agentTitle: prompt.slice(0, 80) },
      ]);
      expect(isPromptTitle(noTurns)).toBe(true);
    });

    await it("needs naming without a name of the person's and without a real agent title", async () => {
      expect(needsNaming(piLike())).toBe(true);
      expect(needsNaming(withUserTitle(piLike(), 'Lotsman'))).toBe(false);
      expect(
        needsNaming(appendTurns(piLike(), [{ kind: 'agent', text: '', at: AT, agentTitle: 'Fix it' }])),
      ).toBe(false);
      expect(needsNaming(withNaming(piLike(), { title: 'Fehler beheben' }))).toBe(false);
    });

    await it('marks a session as continued elsewhere, and keeps its time', async () => {
      const at = '2026-12-20T10:00:00.000Z';
      const moved = withMovedTo(piLike(), { device: 'dev_phone', name: 'Phone', at });
      expect(isMoved(moved)).toBe(true);
      expect(moved.movedTo).toStrictEqual({ device: 'dev_phone', name: 'Phone', at });
      expect(moved.updatedAt).toBe(piLike().updatedAt);
      expect(isMoved(piLike())).toBe(false);
      // An empty device or name changes nothing: a half-filled mark would say nothing.
      expect(withMovedTo(piLike(), { device: '', name: 'Phone', at })).toStrictEqual(piLike());
      expect(withMovedTo(piLike(), { device: 'd', name: '  ', at })).toStrictEqual(piLike());
    });

    await it("labels: the person's name, a real agent title, the given name, then the prompt", async () => {
      const named = withNaming(piLike(), { title: 'Fehler aus letzter Session', icon: 'starred-symbolic' });
      expect(labelOf(named)).toBe('Fehler aus letzter Session');
      expect(named.avatarIcon).toBe('starred-symbolic');
      expect(named.updatedAt).toBe(piLike().updatedAt);
      expect(labelOf(withUserTitle(named, 'Lotsman'))).toBe('Lotsman');
      const later = appendTurns(named, [
        { kind: 'agent', text: '', at: AT, agentTitle: 'Crash in the store' },
      ]);
      expect(labelOf(later)).toBe('Crash in the store');
      // Never named: the prompt's own start, as before.
      expect(labelOf(piLike())).toBe(`${PROMPT.slice(0, 72)}…`);
    });

    await it('ignores an empty name', async () => {
      expect(withNaming(piLike(), { title: '   ' }).namedTitle).toBe(undefined);
    });
  });

  await describe('labelOf', async () => {
    await it('prefers the title', async () => {
      const record = newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT, title: 'My title' });
      expect(labelOf(record)).toBe('My title');
    });

    await it('falls back to the first agent turn, truncated to 72 chars with an ellipsis', async () => {
      const long = 'x'.repeat(100);
      const record = appendTurns(newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT }), [
        { kind: 'user', text: 'ignored — not an agent turn', at: AT },
        { kind: 'agent', text: long, at: AT },
      ]);
      const label = labelOf(record);
      expect(label.length).toBe(73); // 72 chars + the ellipsis character
      expect(label.endsWith('…')).toBe(true);
    });

    await it('keeps a short agent turn as-is, with no ellipsis', async () => {
      const record = appendTurns(newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT }), [
        { kind: 'agent', text: 'short reply', at: AT },
      ]);
      expect(labelOf(record)).toBe('short reply');
    });

    await it('joins a streamed answer instead of stopping at the first chunk', async () => {
      // Measured against `opencode acp`: a one-word reply arrives as two `session/update` chunks,
      // and taking the first alone labelled the session `RESUME-`. A label that stops mid-word is
      // worse than none, because it looks like the answer.
      const record = appendTurns(newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT }), [
        { kind: 'user', text: 'say ok', at: AT },
        { kind: 'agent', text: 'RESUME-', at: AT },
        { kind: 'agent', text: 'OK', at: AT },
      ]);
      expect(labelOf(record)).toBe('RESUME-OK');
    });

    await it('stops at the next user turn', async () => {
      // The label is the OPENING answer, not the whole conversation — joining every agent turn would
      // make a long session's label its entire transcript.
      const record = appendTurns(newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT }), [
        { kind: 'agent', text: 'first ', at: AT },
        { kind: 'agent', text: 'answer', at: AT },
        { kind: 'user', text: 'and now?', at: AT },
        { kind: 'agent', text: 'a much later answer', at: AT },
      ]);
      expect(labelOf(record)).toBe('first answer');
    });

    await it('skips a thought line before the answer', async () => {
      // A model thinks out loud first, and that thinking is not the label. Recorded from the real
      // agent: `thought` chunks routinely arrive before the first `agent_message_chunk`.
      const record = appendTurns(newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT }), [
        { kind: 'thought', text: 'the user wants a short reply', at: AT },
        { kind: 'agent', text: 'OK', at: AT },
      ]);
      expect(labelOf(record)).toBe('OK');
    });

    await it("stops at a tool line between the answer's chunks", async () => {
      // A tool call is not part of the answer, so it ends the run rather than being concatenated
      // into it — otherwise a mid-tool stream boundary would splice `reading the file` into a reply.
      const record = appendTurns(newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT }), [
        { kind: 'agent', text: 'I will check', at: AT },
        { kind: 'tool', text: 'read — completed', at: AT },
        { kind: 'agent', text: 'the file first.', at: AT },
      ]);
      expect(labelOf(record)).toBe('I will check');
    });

    await it('falls back to the id when there is no title and no agent turn', async () => {
      const record = newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT });
      expect(labelOf(record)).toBe('ses_1');
    });
  });

  await describe('session titles — the person > the agent > the prompt', async () => {
    const base = () => newSession({ id: 'ses_1', agent: 'x', cwd: '/tmp', at: AT, title: 'From the prompt' });
    const titled = (title: string): TranscriptEntry => ({
      kind: 'system',
      text: `title: ${title}`,
      at: AT,
      agentTitle: title,
    });

    await it("the agent's title wins over the prompt's", async () => {
      expect(labelOf(appendTurns(base(), [titled('Agent title')]))).toBe('Agent title');
    });

    await it("the person's name wins over the agent's", async () => {
      const record = withUserTitle(appendTurns(base(), [titled('Agent title')]), 'My name');
      expect(labelOf(record)).toBe('My name');
    });

    await it("a later agent title does not overwrite the person's name", async () => {
      const renamed = withUserTitle(base(), 'My name');
      const record = appendTurns(renamed, [titled('Newer agent title')]);
      expect(record.userTitle).toBe('My name');
      expect(record.agentTitle).toBe('Newer agent title');
      expect(labelOf(record)).toBe('My name');
    });

    await it('the last agent title in a batch wins', async () => {
      expect(appendTurns(base(), [titled('first'), titled('second')]).agentTitle).toBe('second');
    });

    await it('a blank agent title is ignored', async () => {
      expect(appendTurns(base(), [titled('  ')]).agentTitle).toBe(undefined);
    });

    await it('trims the name', async () => {
      expect(withUserTitle(base(), '  My name  ').userTitle).toBe('My name');
    });

    await it('an empty name reverts to the agent title, and drops the key', async () => {
      const record = withUserTitle(
        withUserTitle(appendTurns(base(), [titled('Agent title')]), 'Mine'),
        '   ',
      );
      expect('userTitle' in record).toBe(false);
      expect(labelOf(record)).toBe('Agent title');
    });

    await it('an empty name with no agent title reverts to the prompt title', async () => {
      expect(labelOf(withUserTitle(withUserTitle(base(), 'Mine'), ''))).toBe('From the prompt');
    });

    await it('a rename leaves updatedAt alone, so the row keeps its place', async () => {
      expect(withUserTitle(base(), 'Mine').updatedAt).toBe(AT);
    });

    await it("defaultLabelOf is the label without the person's name", async () => {
      const record = withUserTitle(appendTurns(base(), [titled('Agent title')]), 'Mine');
      expect(defaultLabelOf(record)).toBe('Agent title');
      expect(defaultLabelOf(withUserTitle(base(), 'Mine'))).toBe('From the prompt');
    });
  });

  await describe('the archive (ADR 0055)', async () => {
    const node = (id: string, parent?: string, more: Partial<ArchiveNode> = {}): ArchiveNode => ({
      id,
      ...(parent === undefined ? {} : { parent }),
      ...more,
    });
    const away = { archivedAt: '2026-10-01T00:00:00.000Z' };

    await it('counts everything under a marked session, on this device only', async () => {
      const records = [
        node('low', 'mid'),
        node('mid', 'top'),
        node('top', undefined, away),
        node('far', 'top', { parentDevice: 'phone' }),
        node('orphan', 'gone'),
      ];
      expect([...archivedIds(records)].sort()).toStrictEqual(['low', 'mid', 'top']);
      expect(treeOf(records, 'top')).toStrictEqual(['top', 'mid', 'low']);
    });

    await it('says since when, and whether it went by itself, by the nearest mark', async () => {
      const aged = { ...away, archivedBy: 'age' as const };
      const mark = archivedMark([
        node('low', 'top'),
        node('mine', 'top', away),
        node('top', undefined, aged),
        node('in'),
      ]);
      expect(mark('low')).toStrictEqual({ at: away.archivedAt, by: 'age' });
      expect(mark('mine')).toStrictEqual({ at: away.archivedAt });
      expect(mark('in')).toBe(null);
    });

    await it('takes the star of a favourite, and gives none back (ADR 0067)', async () => {
      const record = newSession({ id: 'a', agent: 'opencode', cwd: '/tmp', at: '2026-09-30T00:00:00.000Z' });
      const star = withFavourite(record, away.archivedAt);
      expect([isFavourite(star), isFavourite(record)]).toStrictEqual([true, false]);
      expect(isFavourite({ ...star, parent: 'b' })).toBe(false);
      expect(withFavourite(star, null)).toStrictEqual(record);
      const gone = withArchived(star, away.archivedAt, 'age');
      expect([gone.favouriteAt, gone.archivedBy]).toStrictEqual([undefined, 'age']);
      expect('archivedBy' in withArchived(gone, away.archivedAt)).toBe(false);
      expect(withoutArchived(gone)).toStrictEqual(record);
      // Written there by hand: archived it was no favourite, so it comes back as none.
      expect(withoutArchived({ ...gone, favouriteAt: 'x' })).toStrictEqual(record);
      expect(withTouched(record, away.archivedAt).updatedAt).toBe(record.updatedAt);
    });

    await it('ends on parents that form a loop', async () => {
      const loop = [node('a', 'b'), node('b', 'a')];
      expect(archivedIds(loop).size).toBe(0);
      expect(archivedIds([node('a', 'b', away), node('b', 'a')]).size).toBe(2);
      expect(treeOf(loop, 'a')).toStrictEqual(['a', 'b']);
    });
  });
};
