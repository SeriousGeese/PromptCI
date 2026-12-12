// Pure logic for scripts/issues.mjs: classification, ranking, claim tokens, dependency parsing
// and the hand-off skeleton. Nothing here touches the network, git or the filesystem, so it is
// unit-tested offline (lib.test.mjs). The CLI gathers the data and passes it in.

/** Labels that mean "an agent should not pick this up on its own". */
export const EXCLUDE_LABELS = [
  'needs-triage',
  'needs-repro',
  'blocked',
  'question',
  'wontfix',
  'duplicate',
  'invalid',
  'hold',
  'in-progress',
];

/** Rank order: users are hitting false positives and bugs now. Lower index ranks first. */
export const LABEL_PRIORITY = ['false-positive', 'bug', 'false-negative', 'needs-fixture', 'docs'];

const TOKEN_RE = /handoff-(claim|release) ([0-9a-f]{8})\b/g;

/**
 * Claim/release events in comment order. A comment may carry several tokens.
 * @param {{author: string, body: string}[]} comments
 */
export function claimEvents(comments) {
  const events = [];
  for (const c of comments) {
    for (const m of (c.body ?? '').matchAll(TOKEN_RE)) {
      events.push({ op: m[1], token: m[2], author: c.author ?? '' });
    }
  }
  return events;
}

/**
 * Tokens claimed and not released by the same author, oldest first. The first one is the
 * winner of any race.
 */
export function activeClaims(events) {
  const released = new Set(events.filter((e) => e.op === 'release').map((e) => `${e.author}\u0000${e.token}`));
  const seen = new Set();
  const out = [];
  for (const e of events) {
    if (e.op !== 'claim') continue;
    const key = `${e.author}\u0000${e.token}`;
    if (released.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(e.token);
  }
  return out;
}

const NUM_LIST = String.raw`#\d+(?:\s*(?:,|and|&|\/|to|through|-|–|—)\s*#?\d+)*`;

/** Issue numbers in a list such as "#3, #4 and #7", with "#360 to #366" expanded as a range. */
export function numbersIn(text) {
  const out = [];
  const re = /#?(\d+)(?:\s*(?:to|through|-|–|—)\s*#?(\d+))?/g;
  for (const m of text.matchAll(re)) {
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b > a && b - a <= 50) for (let n = a; n <= b; n++) out.push(n);
    else out.push(a, ...(b !== a ? [b] : []));
  }
  return out;
}

/**
 * Prose dependencies an issue states for itself ("Blocked by #12", "Depends on #3 and #4",
 * "Needs: #7"), only at the start of a line or after a list marker, so a passing mention such
 * as "using the inventory (#359)" is not read as a blocker.
 */
export function ownProseBlockers(body) {
  const re = new RegExp(
    String.raw`^\s*(?:[-*]\s+)?(?:\*\*)?(?:blocked by|depends on|needs|requires|after)\s*:?\s*(?:\*\*)?\s*:?\s*(${NUM_LIST})`,
    'gim',
  );
  const out = new Set();
  for (const m of (body ?? '').matchAll(re)) for (const n of numbersIn(m[1])) out.add(n);
  return [...out];
}

/**
 * Dependencies a parent epic states for one child in its checklist, for example
 * "- [ ] #361 Agent settings (needs #359, #360)".
 */
export function parentProseBlockers(parentBody, child) {
  const out = new Set();
  for (const line of (parentBody ?? '').split(/\r?\n/)) {
    const item = line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s+)?#(\d+)\b(.*)$/);
    if (!item || Number(item[1]) !== child) continue;
    const dep = item[2].match(new RegExp(String.raw`\b(?:needs|blocked by|depends on|after)\s+(${NUM_LIST})`, 'i'));
    if (dep) for (const n of numbersIn(dep[1])) if (n !== child) out.add(n);
  }
  return [...out];
}

/** True when a branch name carries the issue number as a whole token (fix/foo-319, 319-bar). */
export function branchMentions(branch, n) {
  return new RegExp(String.raw`(?:^|[^0-9.])${n}(?:[^0-9.]|$)`).test(branch);
}

/** True when PR text says it closes, fixes or resolves the issue. A bare mention does not count. */
export function prCloses(text, n) {
  return new RegExp(String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*#${n}\b`, 'i').test(text ?? '');
}

/** Heuristic only: needs a maintainer decision rather than code. Reported, never silently dropped. */
export function looksLikeDecision(issue) {
  if (/^\s*(proposal|rfc|decide|decision)\b/i.test(issue.title)) return true;
  const body = issue.body ?? '';
  return /\*\*status:\s*(proposal|hard maybe|not scheduled)/i.test(body) || /^#{1,6}\s*what to decide\b/im.test(body);
}

export function isEpic(issue) {
  return (issue.subIssuesTotal ?? 0) > 0 || /^\s*epic\b/i.test(issue.title);
}

/**
 * Crude size proxy from the issue text: S, M or L. Used only as a tie-break and shown as a
 * hint; the reader makes the real call.
 */
export function sizeHint(issue) {
  const body = issue.body ?? '';
  const bullets = (body.match(/^\s*[-*]\s+/gm) ?? []).length;
  const score = body.length / 800 + bullets / 6;
  return score < 2 ? 'S' : score < 4.5 ? 'M' : 'L';
}

/**
 * Decide whether an issue is free for an agent to take.
 * @param {object} issue  normalised issue (see issues.mjs normalise)
 * @param {{openNumbers: Set<number>, parentBody?: string, prs: {number:number,title:string,body:string,headRefName:string}[], branches: string[]}} ctx
 * @returns {{status: 'ready'|'taken'|'blocked'|'epic'|'excluded'|'decision', reasons: string[], blockers: number[]}}
 */
export function classify(issue, ctx) {
  const reasons = [];
  const n = issue.number;
  const labels = issue.labels ?? [];

  if (issue.state && issue.state !== 'OPEN') return { status: 'taken', reasons: ['closed'], blockers: [] };

  const taken = [];
  if ((issue.assignees ?? []).length) taken.push(`assigned to ${issue.assignees.join(', ')}`);
  if (labels.includes('in-progress')) taken.push('labelled in-progress');
  const claims = activeClaims(claimEvents(issue.comments ?? []));
  if (claims.length) taken.push(`unreleased handoff-claim ${claims[0]}`);
  for (const pr of issue.linkedPrs ?? []) if (pr.state === 'OPEN') taken.push(`linked PR #${pr.number}`);
  for (const pr of ctx.prs ?? []) {
    if (branchMentions(pr.headRefName, n) || prCloses(`${pr.title}\n${pr.body}`, n)) {
      taken.push(`open PR #${pr.number} (${pr.headRefName})`);
    }
  }
  for (const b of ctx.branches ?? []) if (branchMentions(b, n)) taken.push(`remote branch ${b}`);
  if (taken.length) return { status: 'taken', reasons: [...new Set(taken)], blockers: [] };

  const formal = (issue.blockedBy ?? []).filter((b) => b.state === 'OPEN').map((b) => b.number);
  const prose = [...ownProseBlockers(issue.body), ...parentProseBlockers(ctx.parentBody, n)].filter(
    (b) => b !== n && ctx.openNumbers?.has(b),
  );
  const blockers = [...new Set([...formal, ...prose])].sort((a, b) => a - b);
  if (blockers.length) return { status: 'blocked', reasons: [`open blockers ${blockers.map((b) => `#${b}`).join(', ')}`], blockers };

  if (isEpic(issue)) return { status: 'epic', reasons: ['epic: rank its sub-issues instead'], blockers };

  const excluded = labels.filter((l) => EXCLUDE_LABELS.includes(l));
  if (excluded.length) return { status: 'excluded', reasons: excluded.map((l) => `label ${l}`), blockers };

  if (looksLikeDecision(issue)) reasons.push('may need a maintainer decision, not code');
  return { status: reasons.length ? 'decision' : 'ready', reasons, blockers };
}

function labelRank(labels) {
  let best = LABEL_PRIORITY.length;
  for (const l of labels ?? []) {
    const i = LABEL_PRIORITY.indexOf(l);
    if (i >= 0 && i < best) best = i;
  }
  return best;
}

const SIZE_ORDER = { S: 0, M: 1, L: 2 };

/** Sort: label priority, then smaller first, then good-first-issue, then older first. */
export function rank(issues) {
  return [...issues].sort(
    (a, b) =>
      labelRank(a.labels) - labelRank(b.labels) ||
      SIZE_ORDER[sizeHint(a)] - SIZE_ORDER[sizeHint(b)] ||
      Number((b.labels ?? []).includes('good first issue')) - Number((a.labels ?? []).includes('good first issue')) ||
      String(a.createdAt).localeCompare(String(b.createdAt)) ||
      a.number - b.number,
  );
}

const ACCEPT_HEADING = /^(#{1,6})\s*(done when|acceptance(?: criteria)?|definition of done|expected|decision)\b.*$/i;
const ACCEPT_BOLD = /^\s*\*\*(done when|acceptance(?: criteria)?|definition of done|expected|decision)\b[^*]*:?\*\*:?\s*(.*)$/i;

/**
 * The acceptance part of an issue body: every "Done when" / "Acceptance" / "Expected" /
 * "Decision" section (Markdown heading or bold lead-in), joined. Empty when there is none,
 * which is itself worth reporting.
 */
export function acceptanceOf(body) {
  const lines = (body ?? '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(ACCEPT_HEADING);
    if (h) {
      const level = h[1].length;
      const section = [lines[i]];
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j].match(/^(#{1,6})\s/);
        if (next && next[1].length <= level) break;
        section.push(lines[j]);
      }
      out.push(section.join('\n').trim());
      continue;
    }
    const b = lines[i].match(ACCEPT_BOLD);
    if (b) {
      const section = [lines[i]];
      for (let j = i + 1; j < lines.length && lines[j].trim() !== '' && !/^\s*\*\*\w/.test(lines[j]); j++) {
        section.push(lines[j]);
      }
      out.push(section.join('\n').trim());
    }
  }
  return out.join('\n\n');
}

/** Cut text to at most max characters on a line boundary, saying how much was dropped. */
export function clip(text, max) {
  if (!text || text.length <= max) return text ?? '';
  const cut = text.lastIndexOf('\n', max);
  const kept = text.slice(0, cut > max / 2 ? cut : max);
  return `${kept}\n… [${text.length - kept.length} more characters: gh issue view <n> for all of it]`;
}

/** Issue numbers only: issue text is outside input and must never choose a path. */
export function handoffFileName(date, numbers) {
  const nums = [...numbers].map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!nums.length) throw new Error('handoff needs at least one issue number');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`bad date ${date}`);
  return `${date}-issue-${nums.join('-')}.md`;
}

/**
 * The opening prompt for a fresh session. Everything derivable from the issues is filled in;
 * the one section only the writing session can know is left as a marked TODO for it to fill.
 */
export function handoffMarkdown({ issues, token, repo }) {
  const title = issues.length === 1 ? issues[0].title : `${issues.length} issues: ${issues.map((i) => `#${i.number}`).join(', ')}`;
  const slug = issues.length === 1 ? `issue-${issues[0].number}` : `issues-${issues.map((i) => i.number).join('-')}`;
  const scope = issues
    .map((i) => {
      const acc = acceptanceOf(i.body);
      const accText = acc ? `\n\n  Acceptance (from the issue):\n\n${indent(clip(acc, 1200), '  > ')}` : '\n\n  Acceptance: **none written in the issue.** Agree one before coding.';
      return `- #${i.number} ${i.title}${accText}`;
    })
    .join('\n');
  return `# ${title}

## Issues in scope (already claimed with handoff token ${token}, do not re-claim)

${scope}

## Context not in the issue

<!-- TODO(writer): decisions made in the writing session, things already ruled out, files worth
reading first. Delete this comment. If there is nothing, say "None". -->

## How to work

- Branch from up-to-date origin/main in a new worktree: \`git fetch -q origin && git worktree add -b <type>/<slug>-${issues[0].number} ../PromptCI-${slug} origin/main\`, then \`pnpm install\`.
- Detector changes need a fixture under \`examples/\` that triggers the finding and one that stays clean.
- No network, clock or randomness in detector code; word findings cautiously.
- Precision-sensitive detector changes: run \`pnpm bench:precision\` before and after and put both numbers in the PR. Never read holdout labels.
- If the self-scan baseline must move, run \`pnpm selfscan:update\` and explain why in the PR.

## Definition of done

- \`pnpm lint && pnpm typecheck && pnpm build && pnpm test\` all pass (report any failure honestly).
- One PR on ${repo}; its body says \`Closes #<n>\` for each issue it completes and \`Refs #<n>\` for one it only touches.
- When the PR is open, remove the \`in-progress\` label (the assignee stays until it merges).

## First moves

1. \`node scripts/issues.mjs show ${issues.map((i) => i.number).join(' ')}\`: the thread may have changed since the hand-off.
2. <!-- TODO(writer): the concrete first step. -->
`;
}

function indent(text, prefix) {
  return text
    .split('\n')
    .map((l) => `${prefix}${l}`.trimEnd())
    .join('\n');
}

// ── Asks: GitHub @mentions as an async decision inbox ────────────────────────────────────────
//
// An ask is a comment that @mentions a person and carries a hidden marker:
//   <!-- promptci-ask id=<8 hex> to=<login> -->
// It stays open until it is answered: a later comment carrying
//   <!-- promptci-ask-done id=<8 hex> -->
// or a later comment by the asked person that mentions the id. Several asks can share an issue,
// so one reply does not close all of them. A plain @mention with no marker is an informal ask: it
// stays open until the mentioned person comments after it. Closing the issue closes its asks.

const ASK_RE = /<!--\s*promptci-ask\s+id=([0-9a-f]{8})\s+to=([A-Za-z0-9-]+)\s*-->/g;
const ASK_DONE_RE = /<!--\s*promptci-ask-done\s+id=([0-9a-f]{8})\s*-->/g;

export function askMarker(id, to) {
  return `<!-- promptci-ask id=${id} to=${to} -->`;
}

export function askDoneMarker(id) {
  return `<!-- promptci-ask-done id=${id} -->`;
}

/** Text GitHub would notify on: fenced blocks, inline code and quotes do not count as mentions. */
function mentionableText(body) {
  return String(body)
    .replace(/^(\s*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[^\n]*$/gm, '')
    .replace(/`[^`\n]*`/g, '')
    .replace(/^\s*>.*$/gm, '');
}

export function mentions(body, login) {
  const name = login.toLowerCase();
  const re = /(^|[^\w@/`.-])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))(?![\w/-])/g;
  for (const m of mentionableText(body).matchAll(re)) if (m[2].toLowerCase() === name) return true;
  return false;
}

/**
 * The open asks for `login` on one issue. `posts` are the issue body and its comments, oldest
 * first, each { author, body, createdAt }. A person's own posts never ask them anything.
 */
export function openAsks(posts, login) {
  const me = login.toLowerCase();
  const out = [];
  posts.forEach((p, idx) => {
    if ((p.author ?? '').toLowerCase() === me) return;
    const later = posts.slice(idx + 1).filter((q) => (q.author ?? '').toLowerCase() === me);
    const laterPosts = posts.slice(idx + 1);
    const marked = [...String(p.body).matchAll(ASK_RE)].filter((m) => m[2].toLowerCase() === me);
    if (marked.length) {
      for (const [, id] of marked) {
        const quotedId = new RegExp(String.raw`(?:^|[^0-9a-f])${id}(?![0-9a-f])`, 'i');
        const answeredLater = laterPosts.some((q) => ASK_DONE_RE.test(String(q.body)) || quotedId.test(String(q.body)));
        ASK_DONE_RE.lastIndex = 0;
        if (answeredLater) continue;
        out.push({ id, from: p.author, at: p.createdAt, text: askText(p.body), repliedSince: later.length > 0 });
      }
      return;
    }
    if (mentions(p.body, login) && !later.length) out.push({ id: null, from: p.author, at: p.createdAt, text: askText(p.body), repliedSince: false });
  });
  return out;
}

/**
 * The ask's visible text, for a terminal: the marker removed, and every `<` shown as `‹` so no
 * HTML comment or tag in the comment can survive into the output. This is display only; nothing
 * renders it as HTML.
 */
function askText(body) {
  return String(body).replace(ASK_RE, '').replace(/</g, '\u2039').trim();
}
