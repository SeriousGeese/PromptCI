import { describe, expect, it } from 'vitest';
import {
  askDoneMarker,
  askMarker,
  mentions,
  openAsks,
  acceptanceOf,
  activeClaims,
  branchMentions,
  claimEvents,
  classify,
  clip,
  handoffFileName,
  handoffMarkdown,
  looksLikeDecision,
  numbersIn,
  ownProseBlockers,
  parentProseBlockers,
  prCloses,
  rank,
} from './lib.mjs';

const issue = (over = {}) => ({
  number: 10,
  title: 'Something',
  state: 'OPEN',
  body: '',
  createdAt: '2026-01-01T00:00:00Z',
  labels: [],
  assignees: [],
  blockedBy: [],
  linkedPrs: [],
  comments: [],
  subIssuesTotal: 0,
  ...over,
});
const ctx = (over = {}) => ({ prs: [], branches: [], openNumbers: new Set(), ...over });

describe('claim tokens', () => {
  it('the earliest unreleased claim wins', () => {
    const ev = claimEvents([
      { author: 'a', body: 'Claimed. handoff-claim aaaaaaaa' },
      { author: 'a', body: 'Claimed. handoff-claim bbbbbbbb' },
      { author: 'a', body: 'Releasing. handoff-release aaaaaaaa' },
    ]);
    expect(activeClaims(ev)).toEqual(['bbbbbbbb']);
  });

  it('a release by another author does not release the claim', () => {
    const ev = claimEvents([
      { author: 'a', body: 'handoff-claim aaaaaaaa' },
      { author: 'mallory', body: 'handoff-release aaaaaaaa' },
    ]);
    expect(activeClaims(ev)).toEqual(['aaaaaaaa']);
  });

  it('ignores tokens that are not 8 hex characters', () => {
    expect(claimEvents([{ author: 'a', body: 'handoff-claim zzzzzzzz handoff-claim 1234' }])).toEqual([]);
  });
});

describe('dependencies', () => {
  it('reads an epic checklist, ranges included', () => {
    const body = '- [ ] #361 Agent settings (needs #359, #360)\n- [ ] #367 Synthesis (needs #360 to #366)';
    expect(parentProseBlockers(body, 361)).toEqual([359, 360]);
    expect(parentProseBlockers(body, 367)).toEqual([360, 361, 362, 363, 364, 365, 366]);
    expect(parentProseBlockers(body, 999)).toEqual([]);
  });

  it('reads line-leading blocker statements but not passing mentions', () => {
    expect(ownProseBlockers('Blocked by #12 and #13\nUsing the inventory (#359)')).toEqual([12, 13]);
    expect(ownProseBlockers('**Depends on:** #7')).toEqual([7]);
    expect(ownProseBlockers('Follow-up to #411.')).toEqual([]);
  });

  it('does not expand a reversed or huge range', () => {
    expect(numbersIn('#9 to #3')).toEqual([9, 3]);
    expect(numbersIn('#1 to #500')).toEqual([1, 500]);
  });
});

describe('collision signals', () => {
  it('matches the issue number as a whole token in a branch name', () => {
    expect(branchMentions('fix/load-model-followups-319', 319)).toBe(true);
    expect(branchMentions('fix/load-model-followups-3190', 319)).toBe(false);
    expect(branchMentions('release/v0.5.1', 5)).toBe(false);
  });

  it('counts closing keywords, not bare mentions', () => {
    expect(prCloses('Closes #356', 356)).toBe(true);
    expect(prCloses('fixes: #356', 356)).toBe(true);
    expect(prCloses('Refs #356', 356)).toBe(false);
    expect(prCloses('Closes #3567', 356)).toBe(false);
  });
});

describe('classify', () => {
  it('free issue is ready', () => {
    expect(classify(issue(), ctx()).status).toBe('ready');
  });

  it('every collision signal makes it taken, each reason named', () => {
    const v = classify(
      issue({ assignees: ['me'], labels: ['in-progress'], comments: [{ author: 'me', body: 'handoff-claim abcdef12' }] }),
      ctx({ prs: [{ number: 5, title: 't', body: 'Closes #10', headRefName: 'x' }], branches: ['fix/thing-10'] }),
    );
    expect(v.status).toBe('taken');
    expect(v.reasons).toHaveLength(5);
  });

  it('only open blockers block', () => {
    expect(classify(issue({ blockedBy: [{ number: 3, state: 'CLOSED' }] }), ctx()).status).toBe('ready');
    expect(classify(issue({ blockedBy: [{ number: 3, state: 'OPEN' }] }), ctx()).status).toBe('blocked');
    expect(classify(issue({ body: 'Blocked by #4' }), ctx({ openNumbers: new Set() })).status).toBe('ready');
    expect(classify(issue({ body: 'Blocked by #4' }), ctx({ openNumbers: new Set([4]) })).blockers).toEqual([4]);
  });

  it('epics, excluded labels and decisions are separated from ready work', () => {
    expect(classify(issue({ subIssuesTotal: 2 }), ctx()).status).toBe('epic');
    expect(classify(issue({ labels: ['needs-triage'] }), ctx()).status).toBe('excluded');
    expect(classify(issue({ title: 'Proposal: x' }), ctx()).status).toBe('decision');
    expect(looksLikeDecision(issue({ body: '## What to decide, per check\n' }))).toBe(true);
  });
});

describe('rank', () => {
  it('false positives, then bugs, then smaller, then older', () => {
    const order = rank([
      issue({ number: 1, labels: ['enhancement'] }),
      issue({ number: 2, labels: ['bug'] }),
      issue({ number: 3, labels: ['false-positive'] }),
      issue({ number: 4, labels: ['bug'], body: 'x'.repeat(5000) }),
      issue({ number: 5, labels: ['bug'], createdAt: '2025-01-01T00:00:00Z' }),
    ]).map((i) => i.number);
    expect(order).toEqual([3, 5, 2, 4, 1]);
  });
});

describe('acceptance and hand-off', () => {
  it('collects heading and bold-lead-in sections', () => {
    const body = '## Why\nbecause\n\n## Done when\n- a\n- b\n\n## Other\nno\n\n**Expected:** no finding.\nmore\n\nafter';
    const acc = acceptanceOf(body);
    expect(acc).toContain('- b');
    expect(acc).toContain('**Expected:** no finding.\nmore');
    expect(acc).not.toContain('because');
    expect(acc).not.toContain('after');
  });

  it('clip keeps whole lines and says what it dropped', () => {
    const out = clip('aaaa\nbbbb\ncccc', 9);
    expect(out.startsWith('aaaa\nbbbb\n…')).toBe(true);
    expect(out).toContain('more characters');
  });

  it('builds file names from numbers only', () => {
    expect(handoffFileName('2026-12-11', [356, 355])).toBe('2026-12-11-issue-356-355.md');
    expect(() => handoffFileName('2026-12-11', [])).toThrow();
    expect(() => handoffFileName('../x', [1])).toThrow();
  });

  it('the prompt names the token, the acceptance and the writer TODOs', () => {
    const md = handoffMarkdown({ issues: [issue({ title: 'Fix it', body: '## Done when\n- green' })], token: 'abcdef12', repo: 'o/r' });
    expect(md).toContain('handoff token abcdef12');
    expect(md).toContain('> - green');
    expect(md).toContain('TODO(writer)');
    const none = handoffMarkdown({ issues: [issue()], token: 'abcdef12', repo: 'o/r' });
    expect(none).toContain('none written in the issue');
  });
});

describe('asks', () => {
  const post = (author, body, createdAt = '2026-12-11T00:00:00Z') => ({ author, body, createdAt });
  const ask = (id, to, text = 'Keep or hint?') => `@${to} ${text}\n\n${askMarker(id, to)}`;

  it('mentions: ignores code, quotes, emails and other names', () => {
    expect(mentions('hey @zach can you look', 'zach')).toBe(true);
    expect(mentions('hey @Zach.', 'zach')).toBe(true);
    expect(mentions('`@zach` in code', 'zach')).toBe(false);
    expect(mentions('```\n@zach\n```', 'zach')).toBe(false);
    expect(mentions('> @zach said', 'zach')).toBe(false);
    expect(mentions('mail z@zach.dev', 'zach')).toBe(false);
    expect(mentions('@zachary', 'zach')).toBe(false);
    expect(mentions('see org/@zach', 'zach')).toBe(false);
  });

  it('a marked ask stays open until answered by id, even if the person replies elsewhere', () => {
    const posts = [post('lead', 'body'), post('lead', ask('aaaaaaaa', 'zach')), post('lead', ask('bbbbbbbb', 'zach')), post('zach', 'Hint it. (aaaaaaaa)')];
    const open = openAsks(posts, 'zach');
    expect(open.map((a) => a.id)).toEqual(['bbbbbbbb']);
    expect(open[0].repliedSince).toBe(true);
    expect(open[0].text).toBe('@zach Keep or hint?');
  });

  it('a done marker closes a marked ask whoever posts it', () => {
    const posts = [post('lead', ask('aaaaaaaa', 'zach')), post('lead', `Answered. ${askDoneMarker('aaaaaaaa')}`)];
    expect(openAsks(posts, 'zach')).toEqual([]);
  });

  it('a plain mention is open until the person comments after it', () => {
    expect(openAsks([post('lead', '@zach thoughts?')], 'zach')).toHaveLength(1);
    expect(openAsks([post('lead', '@zach thoughts?'), post('zach', 'yes')], 'zach')).toEqual([]);
    expect(openAsks([post('zach', 'note to self @zach')], 'zach')).toEqual([]);
  });

  it('ask text cannot carry HTML: every < is neutralised', () => {
    const [a] = openAsks([post('lead', '@zach pick <!-<!-- x -->- y --!> one <b>x</b> <!-- open')], 'zach');
    expect(a.text.includes('<')).toBe(false);
  });

  it('asks addressed to someone else are not mine', () => {
    expect(openAsks([post('lead', ask('aaaaaaaa', 'dave'))], 'zach')).toEqual([]);
  });
});
