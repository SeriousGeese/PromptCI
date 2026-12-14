# Jobs service

## How the queues work

- Queue monitoring uses Redis queues everywhere.
- Add mode prints a summary of every job it enqueues.
- Type metadata records a label for each queue.

## Rules

- Never use Redis queues.
- Never add debug prints.
