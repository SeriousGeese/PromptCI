/**
 * #491: the scan date a `defer` in `checks` is judged against.
 *
 * `@promptci/core` never reads the clock: `scan()` takes the date as `asOf`. This
 * is where the CLI decides it, and it is the CLI's one clock read that reaches a
 * scan: today's date in UTC, unless `PROMPTCI_AS_OF` names one (to reproduce a
 * scan, or to test a deferral's end). It is only called when a check is
 * deferred, so a scan with no deferral does not depend on the day it runs.
 */
import { isScanDate } from '@promptci/core';

export const AS_OF_ENV = 'PROMPTCI_AS_OF';

export function resolveAsOf(env: Readonly<Record<string, string | undefined>> = process.env, now: () => Date = () => new Date()): string {
  const fromEnv = env[AS_OF_ENV];
  if (fromEnv !== undefined && fromEnv !== '') {
    if (!isScanDate(fromEnv)) throw new Error(`${AS_OF_ENV} must be a calendar date written YYYY-MM-DD (UTC), not "${fromEnv}"`);
    return fromEnv;
  }
  return now().toISOString().slice(0, 10);
}
