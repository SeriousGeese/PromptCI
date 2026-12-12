/**
 * Where the published JSON Schemas are served (#461). The site answers these
 * addresses from the assets of the matching GitHub release; `scripts/report-schema.mjs`
 * stamps the same addresses into each schema's `$id`, and a test keeps the two in step.
 */
export const SCHEMA_BASE_URL = 'https://promptci.seriousgeese.dev/schemas';

/** The key an editor reads to find a JSON file's schema. The config loader ignores it. */
export const SCHEMA_KEY = '$schema';

/** The schema for `.promptci/config.json` as one CLI release published it. */
export function configSchemaUrl(version: string): string {
  return `${SCHEMA_BASE_URL}/${version}/config.schema.json`;
}

/** The schema for `.promptci/custom-rules.json` as one CLI release published it. */
export function customRulesSchemaUrl(version: string): string {
  return `${SCHEMA_BASE_URL}/${version}/custom-rules.schema.json`;
}
