/**
 * The `checks` setting that turns on the two opt-in dead-reference checks
 * (`dead-ref`, `ai-config-skill-dead-ref`), at their default severity. A default
 * scan reports neither (see `OPT_IN_CHECK_IDS` in src/check-overrides.ts), so a
 * test that is about what they find passes this to `scan`, as a repository's
 * `.promptci/config.json` would.
 */
import type { CheckOverrides } from '../src/types.js';

export const DEAD_REF_CHECKS: CheckOverrides = {
  'dead-ref': { severity: 'warning' },
  'ai-config-skill-dead-ref': { severity: 'warning' },
};
