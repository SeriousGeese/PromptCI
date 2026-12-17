/**
 * The `checks` setting that turns on the two opt-in hints `per-file-behavior` and
 * `duplicate-heading-prefix` at their default severity. A default scan reports neither
 * (train precision 2/25 and 3/19), so a test about what they find passes this to `scan`.
 */
import type { CheckOverrides } from '../src/types.js';

export const HINT_CHECKS: CheckOverrides = {
  'per-file-behavior': { severity: 'info' },
  'duplicate-heading-prefix': { severity: 'info' },
};
