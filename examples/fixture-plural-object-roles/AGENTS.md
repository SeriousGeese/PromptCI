# Jobs service

## Queues

- Use Redis queues everywhere.
- Add debug prints liberally while a job is under investigation.
- Keep queue names consistent across workers.

## Legacy notes

- Never use Redis queues.
- Never add debug prints.
