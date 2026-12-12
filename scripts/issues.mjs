#!/usr/bin/env node
// Deterministic GitHub-issue workflow for agent sessions: select, inspect, collision-check,
// claim, release and hand off work. It does in one process what the prompt-next-work and
// issues-bulk skills would otherwise ask an agent to do with a dozen gh calls, and prints only
// the compact result, so the agent's context holds conclusions rather than raw JSON.
//
//   node scripts/issues.mjs ready [--all] [--limit N] [--json]
//       Open issues an agent can take now, ranked. --all also lists the ones it cannot, with why.
//   node scripts/issues.mjs show <n...> [--max N] [--json]
//       A compact brief: labels, parent, blockers, sub-issues, claims, PRs, acceptance, body.
//   node scripts/issues.mjs tree <epic> [--json]
//       An epic's sub-issues with state, blockers (formal and from the epic's checklist), and
//       which are ready now.
//   node scripts/issues.mjs check <n...> [--json]
//       Collision sweep. Exit 1 when any issue is not free.
//   node scripts/issues.mjs claim <n...> [--token T]
//       Check, post a handoff-claim token, confirm it won, assign and label in-progress. All or
//       nothing: if any issue is lost, the ones this run claimed are released. Prints the token.
//   node scripts/issues.mjs release <n...> --token T
//       Undo a claim: unassign, drop in-progress, post handoff-release.
//   node scripts/issues.mjs handoff <n...> --token T [--out file] [--stdout]
//       Write the next session's prompt skeleton to .handoffs/<date>-issue-<n...>.md.
//   node scripts/issues.mjs stale [--hours N] [--json]
//       in-progress or claimed issues with no open PR and no remote branch: claims nobody works.
//   node scripts/issues.mjs ask <n> --to <login> --why "question"
//       Ask someone to decide something: posts an @mention comment with an ask id. Prints the id.
//   node scripts/issues.mjs asks [--for <login>] [--json]
//       The asks inbox: open issues and PRs with an unanswered ask or @mention for you (or --for).
//   node scripts/issues.mjs answer <n> --id <id> --why "decision"
//       Record the answer to an ask on the issue, which closes it in everyone's inbox.
//
// Repository: the gh default for this checkout, or --repo owner/name.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  activeClaims,
  askDoneMarker,
  askMarker,
  acceptanceOf,
  claimEvents,
  classify,
  clip,
  handoffFileName,
  handoffMarkdown,
  parentProseBlockers,
  openAsks,
  ownProseBlockers,
  rank,
  sizeHint,
} from './issues/lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function repoPath(input) {
  const resolved = path.resolve(ROOT, input);
  let existing = resolved;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const realRoot = fs.realpathSync(ROOT);
  const realExisting = fs.realpathSync(existing);
  const relative = path.relative(realRoot, realExisting);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`output path must stay inside the repository: ${input}`);
  }
  return resolved;
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { cmd, nums: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const val = () => {
      const v = rest[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (/^#?\d+$/.test(a)) opts.nums.push(Number(a.replace('#', '')));
    else if (a === '--all') opts.all = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--stdout') opts.stdout = true;
    else if (a === '--limit') opts.limit = Number(val());
    else if (a === '--max') opts.max = Number(val());
    else if (a === '--hours') opts.hours = Number(val());
    else if (a === '--token') opts.token = val();
    else if (a === '--out') opts.out = val();
    else if (a === '--repo') opts.repo = val();
    else if (a === '--to') opts.to = val();
    else if (a === '--for') opts.for = val();
    else if (a === '--why') opts.why = val();
    else if (a === '--id') opts.id = val();
    else if (a === '-h' || a === '--help') opts.cmd = 'help';
    else throw new Error(`unknown argument ${a}`);
  }
  return opts;
}

function gh(args, { input } = {}) {
  return execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}

function ghJson(args) {
  return JSON.parse(gh(args));
}

function repoOf(opts) {
  if (opts.repo) return opts.repo;
  return gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
}

const ISSUE_FIELDS = `
  number title state body createdAt url
  labels(first: 30) { nodes { name } }
  assignees(first: 10) { nodes { login } }
  parent { number }
  subIssuesSummary { total completed }
  blockedBy(first: 20) { nodes { number state } }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: false) { nodes { number state } }
  comments(last: 60) { nodes { author { login } body createdAt } }
`;

function normalise(node) {
  return {
    number: node.number,
    title: node.title,
    state: node.state,
    body: node.body ?? '',
    createdAt: node.createdAt,
    url: node.url,
    labels: node.labels.nodes.map((l) => l.name),
    assignees: node.assignees.nodes.map((a) => a.login),
    parent: node.parent?.number ?? null,
    subIssuesTotal: node.subIssuesSummary?.total ?? 0,
    subIssuesCompleted: node.subIssuesSummary?.completed ?? 0,
    blockedBy: node.blockedBy.nodes,
    linkedPrs: node.closedByPullRequestsReferences.nodes,
    comments: node.comments.nodes.map((c) => ({ author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt })),
  };
}

function fetchOpenIssues(repo) {
  const [owner, name] = repo.split('/');
  const out = [];
  let cursor = null;
  for (;;) {
    const q = `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){issues(states:OPEN,first:50,after:$cursor,orderBy:{field:CREATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{${ISSUE_FIELDS}}}}}`;
    const args = ['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${owner}`, '-F', `name=${name}`];
    if (cursor) args.push('-F', `cursor=${cursor}`);
    const page = JSON.parse(gh(args)).data.repository.issues;
    out.push(...page.nodes.map(normalise));
    if (!page.pageInfo.hasNextPage) return out;
    cursor = page.pageInfo.endCursor;
  }
}

function fetchIssues(repo, nums) {
  const [owner, name] = repo.split('/');
  const parts = nums.map((n) => `i${n}: issue(number: ${Number(n)}) { ${ISSUE_FIELDS} }`).join('\n');
  const q = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts}}}`;
  const data = JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${owner}`, '-F', `name=${name}`])).data.repository;
  return nums.map((n) => {
    const node = data[`i${n}`];
    if (!node) throw new Error(`#${n} is not an issue in ${repo}`);
    return normalise(node);
  });
}

function fetchSubIssues(repo, n) {
  const [owner, name] = repo.split('/');
  const q = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){issue(number:${Number(n)}){subIssues(first:100){nodes{${ISSUE_FIELDS}}}}}}`;
  const data = JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`, '-F', `owner=${owner}`, '-F', `name=${name}`]));
  return data.data.repository.issue.subIssues.nodes.map(normalise);
}

function fetchContext(repo) {
  const prs = ghJson(['pr', 'list', '-R', repo, '--state', 'open', '--limit', '200', '--json', 'number,title,body,headRefName']);
  let branches = [];
  try {
    branches = execFileSync('git', ['ls-remote', '--heads', `https://github.com/${repo}.git`], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\trefs/heads/')[1])
      .filter((b) => b && b !== 'main');
  } catch (error) {
    throw new Error(`could not list remote branches: ${firstLine(error)}`);
  }
  return { prs, branches };
}

function contextFor(issue, base, parents) {
  return { ...base, parentBody: issue.parent ? parents.get(issue.parent)?.body : undefined };
}

function parentBodies(repo, issues, known) {
  const map = new Map(known.map((i) => [i.number, i]));
  const missing = [...new Set(issues.map((i) => i.parent).filter((p) => p && !map.has(p)))];
  if (missing.length) for (const p of fetchIssues(repo, missing)) map.set(p.number, p);
  return map;
}

function labelsShort(labels) {
  return labels.length ? `[${labels.join(',')}]` : '[]';
}

function line(issue, extra = '') {
  return `#${issue.number} ${sizeHint(issue)} ${labelsShort(issue.labels)} ${issue.title}${extra}`;
}

// ---------------------------------------------------------------- commands

function cmdReady(opts) {
  const repo = repoOf(opts);
  const open = fetchOpenIssues(repo);
  const base = { ...fetchContext(repo), openNumbers: new Set(open.map((i) => i.number)) };
  const parents = parentBodies(repo, open, open);
  const rows = open.map((i) => ({ issue: i, verdict: classify(i, contextFor(i, base, parents)) }));
  const byStatus = (s) => rows.filter((r) => r.verdict.status === s);
  const ready = rank(byStatus('ready').map((r) => r.issue));
  const limited = opts.limit ? ready.slice(0, opts.limit) : ready;

  if (opts.json) {
    const pick = (r) => ({ number: r.issue.number, title: r.issue.title, labels: r.issue.labels, size: sizeHint(r.issue), parent: r.issue.parent, status: r.verdict.status, reasons: r.verdict.reasons });
    const ordered = [...limited.map((i) => rows.find((r) => r.issue === i)), ...(opts.all ? rows.filter((r) => r.verdict.status !== 'ready') : [])];
    console.log(JSON.stringify(ordered.map(pick), null, 2));
    return 0;
  }

  console.log(`${repo}: ${open.length} open, ${ready.length} ready (size is a text-length hint, not an estimate)`);
  console.log('\nReady, ranked:');
  for (const i of limited) console.log(`  ${line(i, i.parent ? `  (child of #${i.parent})` : '')}`);
  if (!limited.length) console.log('  (none)');
  const decisions = byStatus('decision');
  if (decisions.length) {
    console.log('\nFree, but may need a maintainer decision rather than code:');
    for (const r of decisions) console.log(`  ${line(r.issue)}`);
  }
  if (opts.all) {
    for (const s of ['blocked', 'epic', 'taken', 'excluded']) {
      const list = byStatus(s);
      if (!list.length) continue;
      console.log(`\n${s[0].toUpperCase()}${s.slice(1)}:`);
      for (const r of list) console.log(`  #${r.issue.number} ${r.issue.title} -- ${r.verdict.reasons.join('; ')}`);
    }
  } else {
    const counts = ['blocked', 'epic', 'taken', 'excluded'].map((s) => `${byStatus(s).length} ${s}`).join(', ');
    console.log(`\nNot shown: ${counts} (--all lists them with reasons).`);
  }
  return 0;
}

function cmdShow(opts) {
  if (!opts.nums.length) throw new Error('show needs issue numbers');
  const repo = repoOf(opts);
  const issues = fetchIssues(repo, opts.nums);
  const max = opts.max ?? 1500;
  const parents = parentBodies(repo, issues, issues);
  const openBlockers = new Set();
  const proseNums = new Set(issues.flatMap((i) => [...ownProseBlockers(i.body), ...parentProseBlockers(parents.get(i.parent)?.body, i.number)]));
  if (proseNums.size) for (const b of fetchIssues(repo, [...proseNums])) if (b.state === 'OPEN') openBlockers.add(b.number);

  const out = issues.map((i) => {
    const prose = [...ownProseBlockers(i.body), ...parentProseBlockers(parents.get(i.parent)?.body, i.number)].filter((b) => openBlockers.has(b));
    const formal = i.blockedBy.filter((b) => b.state === 'OPEN').map((b) => b.number);
    return {
      number: i.number,
      title: i.title,
      state: i.state,
      labels: i.labels,
      assignees: i.assignees,
      parent: i.parent,
      subIssues: i.subIssuesTotal ? `${i.subIssuesCompleted}/${i.subIssuesTotal} done` : null,
      openBlockers: [...new Set([...formal, ...prose])].sort((a, b) => a - b),
      activeClaims: activeClaims(claimEvents(i.comments)),
      linkedOpenPrs: i.linkedPrs.filter((p) => p.state === 'OPEN').map((p) => p.number),
      comments: i.comments.length,
      lastComment: i.comments.at(-1) ? { author: i.comments.at(-1).author, at: i.comments.at(-1).createdAt, body: clip(i.comments.at(-1).body, 400) } : null,
      acceptance: acceptanceOf(i.body),
      body: clip(i.body, max),
    };
  });
  if (opts.json) {
    console.log(JSON.stringify(out, null, 2));
    return 0;
  }
  for (const o of out) {
    console.log(`#${o.number} ${o.title}`);
    console.log(`  state ${o.state} | labels ${labelsShort(o.labels)} | assignees ${o.assignees.join(',') || '-'} | parent ${o.parent ? `#${o.parent}` : '-'}${o.subIssues ? ` | sub-issues ${o.subIssues}` : ''}`);
    console.log(`  open blockers ${o.openBlockers.map((b) => `#${b}`).join(', ') || '-'} | claims ${o.activeClaims.join(',') || '-'} | open PRs ${o.linkedOpenPrs.map((p) => `#${p}`).join(', ') || '-'} | ${o.comments} comments`);
    if (o.lastComment) console.log(`  last comment ${o.lastComment.author} ${o.lastComment.at.slice(0, 10)}: ${o.lastComment.body.replace(/\s+/g, ' ').slice(0, 200)}`);
    console.log(o.acceptance ? `\n  Acceptance:\n${indent(o.acceptance)}` : '\n  Acceptance: none written in the issue.');
    console.log(`\n  Body:\n${indent(o.body)}\n`);
  }
  return 0;
}

function indent(text) {
  return text
    .split('\n')
    .map((l) => `    ${l}`.trimEnd())
    .join('\n');
}

function cmdTree(opts) {
  if (opts.nums.length !== 1) throw new Error('tree needs exactly one epic number');
  const repo = repoOf(opts);
  const [epic] = fetchIssues(repo, opts.nums);
  const subs = fetchSubIssues(repo, epic.number);
  const base = { ...fetchContext(repo), openNumbers: new Set(subs.filter((s) => s.state === 'OPEN').map((s) => s.number)) };
  // Blockers outside the epic still count when they are open.
  const outside = [...new Set(subs.flatMap((s) => [
    ...s.blockedBy.map((b) => b.number),
    ...ownProseBlockers(s.body),
    ...parentProseBlockers(epic.body, s.number),
  ]))].filter((n) => !subs.some((s) => s.number === n));
  if (outside.length) for (const o of fetchIssues(repo, outside)) if (o.state === 'OPEN') base.openNumbers.add(o.number);

  const rows = subs.map((s) => ({ issue: s, verdict: classify(s, { ...base, parentBody: epic.body }) }));
  if (opts.json) {
    console.log(JSON.stringify({ epic: { number: epic.number, title: epic.title }, children: rows.map((r) => ({ number: r.issue.number, title: r.issue.title, state: r.issue.state, status: r.verdict.status, blockers: r.verdict.blockers, reasons: r.verdict.reasons })) }, null, 2));
    return 0;
  }
  console.log(`#${epic.number} ${epic.title} (${epic.subIssuesCompleted}/${epic.subIssuesTotal} done)`);
  for (const r of rows) {
    const mark = r.issue.state !== 'OPEN' ? 'done   ' : r.verdict.status.padEnd(7);
    const why = r.verdict.reasons.length && r.verdict.status !== 'ready' ? `  -- ${r.verdict.reasons.join('; ')}` : '';
    console.log(`  ${mark} #${r.issue.number} ${sizeHint(r.issue)} ${r.issue.title}${why}`);
  }
  const ready = rows.filter((r) => r.issue.state === 'OPEN' && r.verdict.status === 'ready').map((r) => `#${r.issue.number}`);
  console.log(`\nReady now: ${ready.join(', ') || 'none'}`);
  return 0;
}

function checkIssues(repo, nums) {
  const issues = fetchIssues(repo, nums);
  const ctx = fetchContext(repo);
  return issues.map((i) => {
    const v = classify(i, { ...ctx, openNumbers: new Set() });
    // Blockers and epics do not make an issue "taken"; check reports only collisions.
    const free = v.status !== 'taken';
    const notes = free && v.status !== 'ready' ? [`note: ${v.status}: ${v.reasons.join('; ')}`] : [];
    return { number: i.number, title: i.title, free, reasons: free ? notes : v.reasons };
  });
}

function cmdCheck(opts) {
  if (!opts.nums.length) throw new Error('check needs issue numbers');
  const results = checkIssues(repoOf(opts), opts.nums);
  if (opts.json) console.log(JSON.stringify(results, null, 2));
  else for (const r of results) console.log(`#${r.number} ${r.free ? 'FREE ' : 'TAKEN'} ${r.title}${r.reasons.length ? `\n    ${r.reasons.join('\n    ')}` : ''}`);
  return results.every((r) => r.free) ? 0 : 1;
}

function winner(repo, n) {
  const [i] = fetchIssues(repo, [n]);
  return activeClaims(claimEvents(i.comments))[0] ?? null;
}

function release(repo, n, token, { quiet } = {}) {
  gh(['issue', 'comment', String(n), '-R', repo, '--body', `Releasing the hand-off claim; this issue is free again. handoff-release ${token}`]);
  try {
    gh(['issue', 'edit', String(n), '-R', repo, '--remove-assignee', '@me', '--remove-label', 'in-progress']);
  } catch (e) {
    if (!quiet) process.stderr.write(`#${n}: could not unassign or unlabel (${firstLine(e)}); the release comment was posted\n`);
  }
}

function firstLine(e) {
  return String(e.stderr || e.message).split('\n')[0];
}

function cmdClaim(opts) {
  if (!opts.nums.length) throw new Error('claim needs issue numbers');
  const repo = repoOf(opts);
  const token = opts.token ?? crypto.randomBytes(4).toString('hex');
  if (!/^[0-9a-f]{8}$/.test(token)) throw new Error('--token must be 8 hex characters');

  const pre = checkIssues(repo, opts.nums);
  const taken = pre.filter((r) => !r.free);
  if (taken.length) {
    for (const r of taken) console.log(`#${r.number} TAKEN: ${r.reasons.join('; ')}`);
    console.log('Nothing claimed. Taking over someone else\'s work is the caller\'s decision.');
    return 1;
  }

  const won = [];
  for (const n of opts.nums) {
    gh(['issue', 'comment', String(n), '-R', repo, '--body', `Claimed for a hand-off to a fresh agent session. handoff-claim ${token}`]);
    const w = winner(repo, n);
    if (w !== token) {
      console.log(`#${n} LOST the race to claim ${w}; releasing this run's claims.`);
      release(repo, n, token, { quiet: true });
      for (const m of won) release(repo, m, token);
      return 1;
    }
    won.push(n);
  }

  const notes = [];
  for (const n of won) {
    try {
      gh(['issue', 'edit', String(n), '-R', repo, '--add-assignee', '@me', '--add-label', 'in-progress']);
    } catch (e) {
      notes.push(`#${n}: token comment is the whole claim (could not assign/label: ${firstLine(e)}). Ask a maintainer to assign you.`);
    }
  }
  const confirm = fetchIssues(repo, won);
  for (const i of confirm) console.log(`#${i.number} CLAIMED token ${token} | assignees ${i.assignees.join(',') || '-'} | ${i.labels.includes('in-progress') ? 'in-progress' : 'NOT labelled in-progress'}`);
  for (const n of notes) console.log(n);
  console.log(`token ${token}`);
  return 0;
}

function cmdRelease(opts) {
  if (!opts.nums.length || !opts.token) throw new Error('release needs issue numbers and --token');
  const repo = repoOf(opts);
  for (const n of opts.nums) {
    release(repo, n, opts.token);
    console.log(`#${n} released ${opts.token}`);
  }
  return 0;
}

function cmdHandoff(opts) {
  if (!opts.nums.length || !opts.token) throw new Error('handoff needs issue numbers and --token');
  const repo = repoOf(opts);
  const issues = fetchIssues(repo, opts.nums);
  for (const i of issues) {
    if (!activeClaims(claimEvents(i.comments)).includes(opts.token)) throw new Error(`#${i.number} carries no unreleased claim ${opts.token}: claim first, then hand off`);
  }
  const md = handoffMarkdown({ issues, token: opts.token, repo });
  if (opts.stdout) {
    process.stdout.write(md);
    return 0;
  }
  const date = new Date().toISOString().slice(0, 10);
  const file = opts.out ? repoPath(opts.out) : path.join(ROOT, '.handoffs', handoffFileName(date, opts.nums));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, md, { flag: 'wx' });
  console.log(file);
  console.log('Fill the TODO(writer) sections before handing it over.');
  return 0;
}

function cmdStale(opts) {
  const repo = repoOf(opts);
  const hours = opts.hours ?? 24;
  const open = fetchOpenIssues(repo);
  const ctx = fetchContext(repo);
  const now = Date.now();
  const rows = [];
  for (const i of open) {
    const claims = activeClaims(claimEvents(i.comments));
    if (!claims.length && !i.labels.includes('in-progress')) continue;
    const v = classify({ ...i, assignees: [], labels: i.labels.filter((l) => l !== 'in-progress'), comments: [] }, { ...ctx, openNumbers: new Set() });
    const working = v.status === 'taken'; // only PRs and branches remain as signals
    if (working) continue;
    const claimComment = [...i.comments].reverse().find((c) => claims.some((t) => c.body.includes(`handoff-claim ${t}`)));
    const ageH = claimComment ? (now - Date.parse(claimComment.createdAt)) / 36e5 : null;
    if (ageH !== null && ageH < hours) continue;
    rows.push({ number: i.number, title: i.title, claims, ageHours: ageH === null ? null : Math.round(ageH), assignees: i.assignees });
  }
  if (opts.json) console.log(JSON.stringify(rows, null, 2));
  else if (!rows.length) console.log(`No stale claims (older than ${hours}h with no open PR or remote branch).`);
  else for (const r of rows) console.log(`#${r.number} claim ${r.claims.join(',') || '(label only)'} ${r.ageHours ?? '?'}h old, no PR or branch | ${r.title}`);
  return 0;
}

// ── Asks ─────────────────────────────────────────────────────────────────────────────────────

const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

function cmdAsk(opts) {
  if (opts.nums.length !== 1 || !opts.to || !opts.why?.trim()) throw new Error('ask needs one issue number, --to <login> and --why "question"');
  const to = opts.to.replace(/^@/, '');
  if (!LOGIN_RE.test(to)) throw new Error(`--to ${opts.to} is not a GitHub login`);
  const repo = repoOf(opts);
  const id = crypto.randomBytes(4).toString('hex');
  gh(['issue', 'comment', String(opts.nums[0]), '-R', repo, '--body', `@${to} ${opts.why.trim()}\n\n<sub>Ask \`${id}\`: answer with \`node scripts/issues.mjs answer ${opts.nums[0]} --id ${id} --why "..."\` or \`/asks\`.</sub>\n${askMarker(id, to)}`]);
  console.log(`#${opts.nums[0]} asked @${to}: id ${id}`);
  return 0;
}

// `involves:` (author, assignee, commenter or mentioned) rather than `mentions:`: the search
// index can trail a new comment by minutes, and openAsks filters the superset exactly.
function fetchMentioned(repo, login) {
  const q = `query($q: String!, $after: String) {
    search(query: $q, type: ISSUE, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ... on Issue { __typename number title url body createdAt author { login } comments(last: 100) { nodes { author { login } body createdAt } } }
        ... on PullRequest { __typename number title url body createdAt author { login } comments(last: 100) { nodes { author { login } body createdAt } } }
      }
    }
  }`;
  const out = [];
  let after = null;
  for (let page = 0; page < 10; page++) {
    const args = ['api', 'graphql', '-f', `query=${q}`, '-f', `q=repo:${repo} is:open involves:${login}`];
    if (after) args.push('-f', `after=${after}`);
    const res = ghJson(args).data.search;
    out.push(...res.nodes.filter((n) => n && n.number));
    if (!res.pageInfo.hasNextPage) break;
    after = res.pageInfo.endCursor;
  }
  for (const issue of out) {
    const pages = ghJson(['api', '--paginate', '--slurp', `repos/${repo}/issues/${issue.number}/comments?per_page=100`]);
    issue.comments = {
      nodes: pages.flat().map((comment) => ({
        author: { login: comment.user?.login ?? '' },
        body: comment.body ?? '',
        createdAt: comment.created_at,
      })),
    };
  }
  return out;
}

function cmdAsks(opts) {
  const repo = repoOf(opts);
  const login = (opts.for ?? gh(['api', 'user', '--jq', '.login']).trim()).replace(/^@/, '');
  if (!LOGIN_RE.test(login)) throw new Error(`--for ${opts.for} is not a GitHub login`);
  const rows = [];
  for (const n of fetchMentioned(repo, login).filter((issue) => !opts.nums.length || opts.nums.includes(issue.number))) {
    const posts = [
      { author: n.author?.login ?? '', body: n.body ?? '', createdAt: n.createdAt },
      ...n.comments.nodes.map((c) => ({ author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt })),
    ];
    for (const a of openAsks(posts, login)) rows.push({ number: n.number, kind: n.__typename === 'PullRequest' ? 'PR' : 'issue', title: n.title, url: n.url, ...a });
  }
  rows.sort((x, y) => x.at.localeCompare(y.at));
  if (opts.json) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (!rows.length) {
    console.log(`No open asks for @${login} in ${repo}. All clear.`);
    return 0;
  }
  console.log(`${rows.length} open ask(s) for @${login} in ${repo}, oldest first:`);
  for (const r of rows) {
    const tag = r.id ? `ask ${r.id}` : 'mention';
    console.log(`\n#${r.number} (${r.kind}) ${r.title}\n  ${tag} from ${r.from || '?'} ${r.at.slice(0, 10)}${r.repliedSince ? ' | you replied since, but not to this id' : ''}`);
    console.log(indent(clip(r.text, 600)));
  }
  return 0;
}

function cmdAnswer(opts) {
  if (opts.nums.length !== 1 || !opts.id || !opts.why?.trim()) throw new Error('answer needs one issue number, --id <id> and --why "decision"');
  if (!/^[0-9a-f]{8}$/.test(opts.id)) throw new Error('--id must be the 8-hex ask id');
  const repo = repoOf(opts);
  gh(['issue', 'comment', String(opts.nums[0]), '-R', repo, '--body', `**Answer to ask \`${opts.id}\`:** ${opts.why.trim()}\n${askDoneMarker(opts.id)}`]);
  console.log(`#${opts.nums[0]} answered ask ${opts.id}`);
  return 0;
}

const HELP = fs
  .readFileSync(fileURLToPath(import.meta.url), 'utf8')
  .split('\n')
  .slice(1)
  .filter((l, i, all) => all.slice(0, i + 1).every((x) => x.startsWith('//')))
  .map((l) => l.replace(/^\/\/ ?/, ''))
  .join('\n');

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const commands = { ready: cmdReady, show: cmdShow, tree: cmdTree, check: cmdCheck, claim: cmdClaim, release: cmdRelease, handoff: cmdHandoff, stale: cmdStale, ask: cmdAsk, asks: cmdAsks, answer: cmdAnswer };
  if (!opts.cmd || opts.cmd === 'help' || !commands[opts.cmd]) {
    console.log(HELP);
    return opts.cmd && opts.cmd !== 'help' ? 2 : 0;
  }
  return commands[opts.cmd](opts);
}

try {
  process.exitCode = main();
} catch (e) {
  process.stderr.write(`issues: ${firstLine(e)}\n`);
  process.exitCode = 2;
}
