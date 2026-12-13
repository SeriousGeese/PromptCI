---
name: asks
description: >-
  Walk the GitHub asks inbox: open issues and PRs where someone @mentioned you for a decision,
  then record each answer on the issue. Also how to ask someone else. Use when the user runs
  /asks, asks "what is waiting on me", or wants another maintainer to decide something.
---

See AGENTS.md for this repo's core rules. This skill only covers asks: decisions routed to a
person through GitHub @mentions, which `scripts/issues.mjs` tracks.

## What an ask is

- **A marked ask:** a comment that @mentions someone, posted by `issues.mjs ask`, with a hidden
  `promptci-ask id=<8 hex>` marker. Several can share one issue. Each stays open until it is
  answered by id, either through `issues.mjs answer` or by a reply from the asked person that
  quotes the id.
- **A plain @mention:** any other mention in an open issue, PR, or its body. It stays open until
  the mentioned person comments after it.
- Closing the issue closes its asks.

## Invocation

```
/asks                    walk everything waiting on me
/asks <n>                only asks on issue or PR #<n>
/asks --for <login>      read someone else's inbox (read-only; never answer as them)
/asks ask <n> <login> …  route a decision to someone
```

## Walk the inbox

1. `node scripts/issues.mjs asks [--for <login>]`. It lists asks oldest first, with the issue, the
   ask id (or "mention"), who asked, and the question.
2. For each one, in order:
   - Read what the decision needs: `node scripts/issues.mjs show <n>`, plus any file, PR or
     benchmark number the ask cites. Summarise the options in a few lines, with a recommendation
     if the evidence points one way.
   - Ask the user for their decision. The decision is theirs: do not answer an ask on your own
     judgment, and never answer one in someone else's inbox.
   - Record it on the issue: `node scripts/issues.mjs answer <n> --id <id> --why "<decision and
     one-line reason>"`. For a plain mention, a normal reply is the answer: `gh issue comment`.
   - If the decision implies work, say so, and offer to file or claim it. Do not start it unasked.
3. Skipping one is fine: it stays in the inbox. Finish with what was answered, skipped, and any
   follow-up work.

## Ask someone else

```bash
node scripts/issues.mjs ask <n> --to <login> --why "<the question, what you need, and the options>"
```

- One ask per decision, so each can be answered and tracked on its own.
- Make the question self-contained: the evidence (numbers, links), the options, and your
  recommendation if you have one. The person reads it in a GitHub notification.
- The @mention notifies that person, so only ask real logins about real decisions.
