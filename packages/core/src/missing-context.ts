/**
 * Missing-context detector for PromptCI.
 *
 * Flags files when they fail to mention project-specific keywords
 * required for its detected type (Unity, TypeScript, etc.).
 *
 * The detector fires only when NONE of the required keywords are present,
 * minimising false positives on repos that use custom tooling with different
 * command names.
 *
 * All findings are heuristic — wording is cautious.
 */

import * as crypto from 'node:crypto';
import type { InstructionFile, ProjectType, PromptCiIssue } from './types.js';
import { fencedBlockContents, stripCodeBlocks } from './markdown-fences.js';
import { measurementFingerprint } from './baseline.js';
import { UNSCORED_TAG } from './health-score.js';
import { sentenceRoles, type RoledSentence } from './sentence-roles.js';

const PROJECT_TYPE_RULES: Record<
  Exclude<ProjectType, 'auto' | 'unknown'>,
  { keywords: string[]; label: string; minimumPresent: number }
> = {
  unity: {
    // Any one of these signals Unity-specific coverage
    keywords: ['unity', 'monobehaviour', 'gameobject', 'c#', 'unity editor', 'prefab'],
    label: 'Unity',
    minimumPresent: 1,
  },
  typescript: {
    // Broad signals: build command, test runner, or tsconfig reference
    keywords: [
      'npm run build', 'pnpm run build', 'yarn run build', 'pnpm build', 'npm run test',
      'npm test', 'pnpm test', 'yarn test', 'vitest', 'jest', 'typescript', 'tsconfig',
      'tsc ', 'ts-node',
    ],
    label: 'TypeScript',
    minimumPresent: 1,
  },
  dotnet: {
    keywords: ['dotnet', '.sln', '.csproj', 'xunit', 'nunit', 'mstest', 'dotnet test', 'dotnet build'],
    label: '.NET',
    minimumPresent: 1,
  },
  nextjs: {
    keywords: ['next.js', 'nextjs', 'next build', 'next dev', 'app router', 'pages router', 'vercel'],
    label: 'Next.js',
    minimumPresent: 1,
  },
  python: {
    keywords: ['python', 'pip', 'poetry', 'venv', 'pytest', 'pyproject.toml'],
    label: 'Python',
    minimumPresent: 1,
  },
  go: {
    keywords: ['golang', 'go.mod', 'go test', 'go build'],
    label: 'Go',
    minimumPresent: 1,
  },
  rust: {
    keywords: ['rust', 'cargo', 'cargo build', 'cargo test', 'rustc'],
    label: 'Rust',
    minimumPresent: 1,
  },
};

function issueId(key: string): string {
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  return `missing-context-${hash}`;
}

/**
 * MC1: raw `String.includes` let bare single-word keywords match as a
 * substring of an unrelated word — 'go' inside "algorithm"/"logo"/"django"/
 * "good", 'pip' inside "pipeline", 'rust' inside "trust", 'unity' inside
 * "community"/"opportunity" — making the "Missing X-specific context" check
 * effectively unable to ever fire for those project types.
 * Multi-word/punctuated keywords ("go test", "go.mod", "c#") are specific
 * enough that plain substring matching is safe and stays unchanged; only a
 * BARE alphanumeric word gets a `\b` word-boundary regex instead.
 */
function keywordPresent(content: string, keyword: string): boolean {
  const kw = keyword.toLowerCase();
  if (/[^a-z0-9]/.test(kw)) return content.includes(kw);
  return new RegExp(`\\b${kw}\\b`).test(content);
}

// ── Global checks (independent of project type) ───────────────────────────────


/** Patterns that only count when found INSIDE a fenced code block's content. */
const FENCED_SETUP_COMMAND_PATTERNS = [
  /(npm|pnpm|yarn|bun|uv)\s+(install|ci|run|sync|test|build|lint|add)/,
  /dotnet\s+(build|test|restore)/,
  /make\s+(build|test|install)/,
  /cargo\s+(build|test)/,
  /go\s+(build|test)/,
  /uv\s+(run|sync|install|add)\b/,
  // BUG-011: Python
  /pip\s+(install|sync|download)\b/,
  // #621: `python3` and `python3.12` too, and the standard library's `unittest`.
  /python(?:3(?:\.\d+)?)?\s+-m\s+(venv|pytest|unittest|pip|build)\b/,
  /python(?:3(?:\.\d+)?)?\s+setup\.py\b/,
  /\bpytest\b/,
  // C and C++: CMake (`cmake ..`, `cmake -B build`, `cmake --build .`), CTest, Meson, Bazel.
  /\bcmake\s+(?:\.\.|-[SBG]|--build|--preset|--install)/,
  /\bctest\b/,
  /\bmeson\s+(?:setup|compile|test)\b/,
  /\bbazel\s+(?:build|test)\b/,
];

/**
 * Patterns that signal a setup/validation command via inline backticks or
 * plain prose — these are legitimate signals regardless of surrounding
 * fence context, so they're tested against the FULL content, not just
 * extracted block contents.
 */
const PROSE_SETUP_COMMAND_PATTERNS = [
  // Inline backtick commands: `npm run build`, `pnpm test`, `uv sync`, etc.
  /`(npm|pnpm|yarn|bun)\s+(run\s+)?(build|test|lint|install)/,
  /`(uv|dotnet)\s+(run|sync|install|test|build)/,
  // BUG-011: Python — inline backtick
  /`pip\s+(install|sync)/,
  /`python(?:3(?:\.\d+)?)?\s+-m\s+(venv|pytest|unittest|pip)/,
  /`pytest\b/,
  // BUG-011: Go — inline backtick (fenced block pattern exists above but not inline)
  /`go\s+(build|test|run|install)\b/,
  // C and C++ — inline backtick: `cmake --build build`, `ctest`, `meson test`, `bazel test //...`.
  /`(?:cmake\s+(?:\.\.|-[SBG]|--build|--preset|--install)|ctest\b|meson\s+(?:setup|compile|test)\b|bazel\s+(?:build|test)\b)/,
  // Plain prose with explicit command names
  /(npm|pnpm|yarn|bun)\s+run\s+(build|test|lint)/i,
  /\b(?:pnpm|bun)\s+(build|test|install|lint)/i,
  /\buv\s+(run|sync|install|add)\b/i,
  /\b(install|build|test)\s+(command|step|instruction)/i,
  /how\s+to\s+(install|build|run|test)/i,
  /getting\s+started/i,
  // BUG-011: Python — plain prose
  /\bpip\s+install\b/i,
  /\bpython(?:3(?:\.\d+)?)?\s+-m\s+(venv|pytest|unittest|pip|build)\b/i,
  /\bpytest\b/i,
  /\bpython(?:3(?:\.\d+)?)?\s+setup\.py\b/i,
  // BUG-011: Go — plain prose
  /\bgo\s+(test|build|run)\s/i,
  // #282: Maven and Gradle (`mvn verify`, `mvnw.cmd test`, `./gradlew check`, `./gradlew :app:testDebugUnitTest`), inline or in a block.
  /(?:^|[\s`(/])mvnw?(?:\.cmd)?\s+(?:-[\w.=-]+\s+){0,4}(?:clean\s+)?(test|verify|install|package)\b/im,
  /(?:^|[\s`(/])gradlew?(?:\.bat)?\s+(?:-[\w.=-]+\s+){0,4}(?:clean\s+)?(?::?[\w-]{1,40}:){0,4}(\w{0,40}[Tt]est\w{0,40}|check|build)\b/im,
  // #282: Ruby (`bin/rails test`, `bundle exec rspec`, `rake test`) and `bundle install`.
  /\b(?:rspec|rake\s+(?:test|spec)|rails\s+test|bundle\s+(?:install|exec\s+rake))\b/i,
  // #282: PHP (`phpunit`, `pest`, `paratest`, `codecept run`, `artisan test` / `sail test`,
  // `composer test|check|ci`) and `composer install`.
  /\b(?:phpunit|pest|paratest|codecept\s+run|artisan\s+test|sail\s+(?:artisan\s+)?test|composer\s+(?:install|(?:run(?:-script)?\s+)?(?:test|check|ci)))\b/i,
];

/**
 * Patterns that signal security / secret-handling awareness in instructions.
 * Use non-word-boundary suffixes so plurals match: "secrets", "credentials", etc.
 */
const SECURITY_PATTERNS = [
  /\b(auth(entication|orization)?|rls|row.?level.?security)\b/i,
  // Plurals: secrets, credentials, passwords, tokens, api keys
  /\bsecrets?\b/i,
  /\bcredentials?\b/i,
  /\bpasswords?\b/i,
  /\bapi.?keys?\b/i,
  /\btokens?\b/i,
  /\b(sanitize|sanitises?|injection)\b/i,
  // "unsanitized inputs", "input sanitization", "sanitizing paths".
  /\b(?:un)?saniti[sz](?:ed|ing|ation)\b/i,
  // A supply-chain rule ("install scripts are off, which closes the supply-chain path") is security guidance.
  /\bsupply[- ]chain\b/i,
  /\bvalidate\b.{0,50}\b(input|param)s?\b/i,
  /\b(never\s+commit|do\s+not\s+commit|don.?t\s+commit).{0,50}\b(secret|key|credential)s?\b/i,
  /\b(env(ironment)?\s+var|\.env)\b/i,
  /\b(ssm|parameter\s+store|vault|keychain)\b/i,
];

function checkSetupCommands(files: InstructionFile[]): PromptCiIssue | null {
  const combined = files.map((f) => f.content).join('\n');
  const fencedContent = fencedBlockContents(combined);
  const hasSetup =
    FENCED_SETUP_COMMAND_PATTERNS.some((p) => p.test(fencedContent)) ||
    PROSE_SETUP_COMMAND_PATTERNS.some((p) => p.test(combined));
  if (hasSetup) return null;

  return {
    id: issueId('missing-setup-commands'),
    severity: 'warning',
    category: 'missing_context',
    title: 'No setup or validation commands found',
    summary:
      'No instruction file appears to document how to install dependencies, build, or run tests. ' +
      'Agents cannot reliably set up or validate the project without this.',
    filePaths: files.map((f) => f.path),
    locations: [],
    evidence: ['No install/build/test commands found in any instruction file.'],
    recommendation:
      'Add a "Setup" or "Getting Started" section with the exact commands to install, build, and test: ' +
      'e.g. "pnpm install && pnpm build && pnpm test".',
    confidence: 0.75,
  };
}

/**
 * BUG-007: Detect credential sections that describe storage but omit the security
 * surface (token scopes, validation, expiry/rotation).
 *
 * Fires when:
 *   1. A sentence documents a credential the project uses (see below), and
 *   2. none of the files document scopes, token validation, or expiry handling
 *
 * This catches the pattern from GraftCLI: Security/Credentials sections that tell
 * agents WHERE tokens are stored but not what scopes they need or how they expire.
 *
 * #608: a mention of a credential is not a credential section. "Do not hardcode API
 * keys or tokens" documents no credential, so there is no scope or expiry to state, and
 * the file that says it is the better one. A sentence counts when it is a statement or
 * a rule to follow (not a prohibition, a heading, a table cell, an example, a question or
 * a pointer), names a credential, and says how it is obtained, where it is stored, or
 * which one a task needs. Every sentence is judged on its own, in its own file. Fenced
 * code never reaches the sentence layer as prose. With no labelled right example of the
 * finding, it is an unscored hint.
 */
/** Credentials the check knows by name. Plural forms ("API keys") name credentials in general. */
const CREDENTIAL_TERMS = [
  /\b(?:oauth|api\s*key|access\s*token|bearer\s*token|personal\s*access\s*token|github\s+token|gitlab\s+token)/i,
  /\bPAT\b/,
  /\b(?:credential|token)\s+storage\b/i,
];

/** One specific credential: a singular name ("the GitHub token", "the deploy API key"), not credentials in general. */
const SPECIFIC_CREDENTIAL =
  /\b(?:api\s*key|access\s*token|bearer\s*token|github\s+token|gitlab\s+token|oauth\s+(?:token|secret|client\s+secret))\b|\bPAT\b/i;

/** A credential a person can create or be asked for. Bare "OAuth" is a protocol, not a credential. */
const ACQUIRABLE =
  '(?:api\\s*keys?|access\\s*tokens?|bearer\\s*tokens?|github\\s+tokens?|gitlab\\s+tokens?|oauth\\s+(?:tokens?|secrets?|credentials?))\\b';

/** A bare "token" or "credentials" names a credential only under a heading that is about credentials. */
const BARE_CREDENTIAL_WORDS = /\b(?:tokens?|credentials?)\b/i;
const CREDENTIAL_HEADING = /\b(?:credentials?|authentication|auth)\b/i;

/** A place a credential is kept. A bare verb ("keep", "set", "store") names none. */
const CREDENTIAL_STORE =
  /\.env\b|\b(?:keychain|keyring|vault|secrets?\s+manager|password\s+manager|1password|bitwarden|lastpass|env(?:ironment)?\s+var(?:iable)?s?|(?:config(?:uration)?|credentials?)\s+file|config\.(?:ya?ml|json|toml|ini))\b/i;

/** Words that end a verb's object phrase: "Get approval before changing the OAuth flow". */
const PHRASE_BREAK = '(?:before|after|for|to|in|on|of|with|from|when|that|if|and|or|about|by|at|as|until|while)';
const OBJECT_GAP = `(?:\\s+(?!${PHRASE_BREAK}\\b)[\\w'-]+){0,3}\\s+`;

/** An acquisition verb that takes the credential as its object ("Create an API key"). */
const ACQUIRE_OBJECT = new RegExp(
  `\\b(?:create|creates|created|creating|generate|generates|generated|generating|obtain|obtains|obtained|issue|issues|issued|mint|mints|minted|provision|provisions|provisioned|get|gets|fetch|fetches|fetched|request|requests|requested)${OBJECT_GAP}${ACQUIRABLE}`,
  'i',
);

/** "You need an OpenAI API key": which credential a task needs. */
const NEED_OBJECT = new RegExp(`\\b(?:need|needs|require|requires|required|expect|expects)${OBJECT_GAP}${ACQUIRABLE}`, 'i');
/** A product or service as the subject ("The API requires a bearer token") describes the product, not a task. */
const PRODUCT_SUBJECT = /\b(?:api|server|service|endpoint|backend|gateway|app|application|route|client|library|sdk)\b/i;

/** A condition before the need: "If a test needs an API key, mock it" states no need. */
const CONDITION_LEAD = /\b(?:if|when|whenever|unless)\b/i;

/** A prohibition clause anywhere in the sentence. */
const NEGATION = /\b(?:never|not|no|without|nor|cannot|avoid|out\s+of)\b|n['’]t\b/i;

/** Roles that make no statement of their own about the project's credentials. */
const NO_CREDENTIAL_CLAIM_ROLES = new Set(['heading', 'table-cell', 'example', 'question']);

/** Longest sentence read: a single huge line cannot make the patterns slow. */
const MAX_SENTENCE_CHARS = 2000;

/** A sentence's text with quotations and bare URLs blanked. Link text stays: "[personal access token](...)". */
function claimText(s: RoledSentence): string {
  const spans: Array<[number, number]> = [...s.quoteSpans];
  for (const [start, end] of s.linkSpans) if (/^https?:\/\//i.test(s.text.slice(start, end))) spans.push([start, end]);
  spans.sort((x, y) => x[0] - y[0]);
  let out = '';
  let at = 0;
  for (const [start, end] of spans) {
    const from = Math.max(start, at);
    if (end <= from) continue;
    out += s.text.slice(at, from) + ' '.repeat(end - from);
    at = end;
  }
  return (out + s.text.slice(at)).slice(0, MAX_SENTENCE_CHARS);
}

function documentsCredential(s: RoledSentence, headings: string[]): boolean {
  if (NO_CREDENTIAL_CLAIM_ROLES.has(s.role) || s.directive?.polarity === 'dont') return false;
  const text = claimText(s);
  const named = CREDENTIAL_TERMS.some((p) => p.test(text));
  const underCredentialHeading = headings.some((h) => CREDENTIAL_HEADING.test(h));
  const bare = !named && underCredentialHeading && BARE_CREDENTIAL_WORDS.test(text);
  if (!named && !bare) return false;
  // A sentence that holds a prohibition clause documents a credential only when it names one specific
  // credential ("The GitHub token is stored in the keychain, never in the repo"), not credentials in general.
  if (NEGATION.test(text) && !SPECIFIC_CREDENTIAL.test(text)) return false;

  if (CREDENTIAL_STORE.test(text)) return true;
  if (bare) return false;
  // The sentence names no store: it must say how a credential is obtained or which one a task needs.
  const needed = NEED_OBJECT.exec(text);
  const beforeNeed = needed ? text.slice(0, needed.index) : '';
  if (needed && !PRODUCT_SUBJECT.test(beforeNeed) && !CONDITION_LEAD.test(beforeNeed)) return true;
  // A rule or step may say how a credential is obtained; a plain statement ("The server issues an access
  // token") describes the product.
  return s.role !== 'description' && ACQUIRE_OBJECT.test(text);
}

const CREDENTIAL_SURFACE_PATTERNS = [
  // Token scopes / permissions documented
  /\b(?:scope[sd]?|permission[sd]?|required\s+scope|token\s+scope)/i,
  // Validation / verification in any form (validate, validated, verifying, verified, etc.)
  /\b(?:validat(?:e[sd]?|ion|ing)|verif(?:y|ied|ies|ication|ying))\b/i,
  // Expiry or rotation documented
  /\btoken\s+(?:expir[yi]|refresh|rotat)/i,
  /\b(?:expir(?:y|ation|e[sd]?|ing)|refresh\s+token|token\s+rotation)\b/i,
];

function checkCredentialSurface(files: InstructionFile[]): PromptCiIssue | null {
  const documenting: Array<{ file: InstructionFile; sentence: RoledSentence }> = [];
  for (const file of files) {
    const roles = sentenceRoles(file.content);
    for (const sentence of roles.sentences) {
      if (documentsCredential(sentence, roles.layer.blocks[sentence.block]!.headingPath)) {
        documenting.push({ file, sentence });
      }
    }
  }
  if (documenting.length === 0) return null;

  const combined = files.map((f) => f.content).join('\n');
  const hasSurfaceDoc = CREDENTIAL_SURFACE_PATTERNS.some((p) => p.test(combined));
  if (hasSurfaceDoc) return null;

  const first = documenting[0]!;
  return {
    id: issueId('missing-credential-surface'),
    severity: 'warning',
    // A hint: no labelled finding of this check was ever right, so it costs no score.
    tags: [UNSCORED_TAG],
    category: 'missing_context',
    title: 'Credential section missing scope/validation/expiry documentation',
    summary:
      'Instruction files describe credential or token storage but do not document ' +
      'required token scopes, how tokens are validated on first use, or how token ' +
      'expiry and rotation are handled. Agents cannot safely handle auth edge cases ' +
      'without this information. ' +
      `A credential is documented at ${first.file.relativePath ?? first.file.path}:${first.sentence.startLine}.`,
    filePaths: files.map((f) => f.path),
    // Empty: a located finding is only hidden by an ignore that overlaps its lines; this one keeps
    // answering to any `promptci-ignore: missing_context` in the files it lists.
    locations: [],
    evidence: [
      'Credential/token handling found, but no mention of scopes, validation, or expiry.',
    ],
    recommendation:
      'Add documentation covering: (1) which OAuth scopes or API permissions are required, ' +
      '(2) how tokens are validated on first use or after rotation, ' +
      '(3) what happens when a token expires (error message, re-auth flow).',
    confidence: 0.65,
  };
}

/**
 * #372: a heading that names security ("## Security", "## Security Policy") over some
 * guidance is a security section, whatever words its body uses (a pointer to the
 * vulnerability-reporting policy, say). A heading with nothing under it, or only a
 * placeholder ("TBD", "None"), is not.
 */
function hasSecuritySection(content: string): boolean {
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^ {0,3}#{1,6}[ \t]/.test(lines[i]!) || !/\bsecurity\b/i.test(lines[i]!)) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length && !/^ {0,3}#{1,6}[ \t]/.test(lines[j]!); j++) {
      if (lines[j]!.trim()) body.push(lines[j]!.trim());
    }
    const text = body.join(' ').replace(/^[-*+]\s+/, '');
    if (text.split(/\s+/).length >= 2 &&!/^(?:none|tbd|todo|n\/a|coming soon)\b/i.test(text)) return true;
  }
  return false;
}

/**
 * #389: a list item whose lead term is "Security", set off like a label
 * (`3. **Security** — unsanitized inputs at system boundaries`, `- Security: ...`),
 * over some guidance: a review priority or a rule about security, the list form
 * of a security section. The word inside a sentence ("see the security docs") is
 * a mention, not a rule, and an item with no guidance after the label, or only a
 * placeholder, does not count either. Fenced code is left out.
 */
const SECURITY_ITEM_RE =
  /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\*\*|__)?security(?::(?:\*\*|__)|(?:\*\*|__)?\s*(?::|—|–|--?(?=\s)))[ \t]*(.*)$/i;

function hasSecurityListItem(content: string): boolean {
  const lines = stripCodeBlocks(content).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = SECURITY_ITEM_RE.exec(lines[i]!);
    if (!m) continue;
    const body = [m[1]!.trim()];
    // Continuation lines: indented text of the same item, up to the next item or blank line.
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]!) && !/^\s*(?:[-*+]|\d{1,3}[.)])\s/.test(lines[j]!); j++) {
      body.push(lines[j]!.trim());
    }
    const text = body.join(' ').trim();
    // A pointer ("see the wiki") or a placeholder is a mention, not guidance.
    if (
      text.split(/\s+/).length >= 3 &&
      !/^(?:none|tbd|todo|wip|pending|n\/a|not\s+applicable|not\s+covered|out\s+of\s+scope|coming\s+soon|to\s+be\s+(?:written|added|done)|(?:handled|owned|covered)\s+by|see\b|refer\s+to\b|read\b)/i.test(text)
    ) {
      return true;
    }
  }
  return false;
}

function checkSecurityRules(files: InstructionFile[]): PromptCiIssue | null {
  const combined = files.map((f) => f.content).join('\n');
  const hasSecurity =
    hasSecuritySection(combined) || hasSecurityListItem(combined) || SECURITY_PATTERNS.some((p) => p.test(combined));
  if (hasSecurity) return null;

  return {
    id: issueId('missing-security-rules'),
    severity: 'info',
    category: 'missing_context',
    title: 'No security or secret-handling rules found',
    summary:
      'No instruction file mentions authentication, secrets, API keys, RLS policies, or input validation. ' +
      'Agents that handle user data or credentials benefit from explicit security guidelines.',
    filePaths: files.map((f) => f.path),
    locations: [],
    evidence: ['No auth, secrets, RLS, or input validation keywords found.'],
    recommendation:
      'Add a security section covering: how auth is handled, where secrets live (.env, vault), ' +
      'RLS/data-isolation requirements, and what agents must never commit or log.',
    confidence: 0.65,
  };
}

// ── BUG-008: Secret rotation / incident response check ───────────────────────

/**
 * Patterns indicating the project handles security-sensitive credentials or keys
 * (JWT, TLS, API signing keys, etc.) that require rotation procedures.
 */
const SECURITY_SENSITIVE_PATTERNS = [
  // #372: "JWT" alone names a topic ("JWT attacks" in a security tool's feature list); the
  // project holds something to rotate only when a JWT secret or key is named.
  /\b(?:jwt|json\s+web\s+token)s?\s+(?:secret|(?:signing\s+|private\s+)?key)s?\b/i,
  // A JWT signed with a shared secret or an HMAC algorithm holds a secret to rotate.
  /\b(?:jwt|json\s+web\s+token)s?\b[^.\n]{0,80}\b(?:signed\s+with|hs(?:256|384|512)|shared\s+secret)\b/i,
  /\b(?:hs(?:256|384|512)|shared\s+secret)\b[^.\n]{0,80}\b(?:jwt|json\s+web\s+token)s?\b/i,
  /\bjwks\b/i,
  /\b(?:tls|ssl)\s+(?:cert(?:ificate)?|key)\b/i,
  /\bsigning\s+key\b/i,
  /\b(?:private|secret)\s+key\b/i,
  /\bapi\s+(?:secret|signing)\b/i,
  /\b(?:redis|kafka|broker)\s+(?:credential|password|secret|auth)\b/i,
  /\bkey\s+(?:store|vault|ring)\b/i,
];

/**
 * Patterns indicating rotation, key compromise response, or incident procedures
 * are documented.
 */
const SECRET_ROTATION_PATTERNS = [
  /\b(?:rotat(?:e[sd]?|ion|ing)|key\s+rotation|secret\s+rotation|credential\s+rotation)\b/i,
  /\b(?:compromis(?:e[sd]?|ing)|key\s+compromise|breach)\b/i,
  /\b(?:incident\s+response|security\s+incident)\b/i,
  /\b(?:revo(?:ke[sd]?|cation)|invalidat(?:e[sd]?|ion))\b/i,
  /\bwhat\s+to\s+do\s+(?:if|when)\s+.{0,40}(?:key|secret|credential|token)\b/i,
  /\b(?:key|secret|token|cert(?:ificate)?)\s+expir(?:y|ation|es?|ing)\b/i,
  /\brenew(?:ing|al|ed)?\s+(?:cert(?:ificate)?|key|token)\b/i,
];

function checkSecretRotation(files: InstructionFile[]): PromptCiIssue | null {
  const combined = files.map((f) => f.content).join('\n');
  const hasSensitiveKeys = SECURITY_SENSITIVE_PATTERNS.some((p) => p.test(combined));
  if (!hasSensitiveKeys) return null;

  const hasRotationDocs = SECRET_ROTATION_PATTERNS.some((p) => p.test(combined));
  if (hasRotationDocs) return null;

  return {
    id: issueId('missing-secret-rotation'),
    // A hint: on the precision benchmark it had no right finding on any train set; the key
    // names it reads ("JWT secret", "signing key") often describe the product being built,
    // not keys the agent handles.
    severity: 'warning',
    tags: [UNSCORED_TAG],
    category: 'missing_context',
    title: 'Security-sensitive project missing secret rotation / incident response guidance',
    summary:
      'Instruction files reference security-sensitive credentials or cryptographic keys (JWT, TLS, signing keys, etc.) ' +
      'but do not document how to rotate them, what to do on suspected compromise, or how to handle expiry. ' +
      'Agents cannot safely manage security events without this information.',
    filePaths: files.map((f) => f.path),
    locations: [],
    evidence: [
      'Security-sensitive key/credential references found, but no rotation, compromise, or incident-response procedure documented.',
    ],
    recommendation:
      'Add a section covering: (1) how to rotate secrets or API keys, ' +
      '(2) what to do if a key is suspected compromised (revoke, re-issue, notify), ' +
      '(3) how certificate/token expiry is handled.',
    confidence: 0.65,
  };
}

// ── BUG-009: Environment variable list completeness check ─────────────────────

/**
 * Pattern for environment variable names: ALL_CAPS identifiers of ≥ 4 chars.
 * Common enough to appear in any project that uses env vars.
 */
const ENV_VAR_NAME_RE = /\b([A-Z][A-Z0-9_]{3,})\b/g;

/**
 * Patterns that indicate a comprehensive env var section exists.
 */
const ENV_SECTION_PATTERNS = [
  /\b(?:environment\s+variables?|env\s+vars?|required\s+(?:env(?:ironment)?\s+)?variables?)\b/i,
  /\.env\.example\b/i,
  /\benv(?:ironment)?\s+(?:setup|configuration|config)\b/i,
  /\bconfigure\s+(?:your\s+)?environment\b/i,
];

/** Common all-caps words that are not environment variable names. */
const ENV_VAR_STOP_WORDS = new Set([
  'API', 'URL', 'HTTP', 'HTML', 'JSON', 'SQL', 'JWT', 'TLS', 'SSL', 'RLS',
  'CRUD', 'REST', 'CORS', 'UUID', 'AUTH', 'NOTE', 'TODO', 'HACK', 'FIXME',
  'WARN', 'INFO', 'NULL', 'TRUE', 'FALSE', 'NONE', 'VOID', 'ENUM', 'TYPE',
  'TEST', 'PROD', 'DEV', 'DOCS', 'SKIP', 'PASS', 'FAIL', 'DONE', 'STOP',
]);

function checkEnvVarList(files: InstructionFile[]): PromptCiIssue | null {
  const combined = files.map((f) => f.content).join('\n');
  const hasEnvSection = ENV_SECTION_PATTERNS.some((p) => p.test(combined));
  if (hasEnvSection) return null;

  // Count distinct env-var-like names, excluding common false-positive caps words
  const envVarNames = new Set<string>();
  let m: RegExpExecArray | null;
  const re = new RegExp(ENV_VAR_NAME_RE.source, ENV_VAR_NAME_RE.flags);
  while ((m = re.exec(combined)) !== null) {
    const name = m[1]!;
    // #372: `AI_POLICY.md` and `PULL_REQUEST_TEMPLATE.md` are file names, and `COMPOSE_*`
    // is a family of names, not one variable to document.
    if (name.endsWith('_') || /^\.[A-Za-z]/.test(combined.slice(m.index + name.length, m.index + name.length + 2))) continue;
    if (!ENV_VAR_STOP_WORDS.has(name) && name.includes('_')) {
      // Must contain an underscore — distinguishes real env vars from acronyms
      envVarNames.add(name);
    }
  }

  // Only flag when ≥ 3 distinct env vars are named but there's no dedicated section
  if (envVarNames.size < 3) return null;

  const examples = [...envVarNames].slice(0, 4).join(', ');

  return {
    id: issueId('missing-env-var-list'),
    severity: 'info',
    // A hint: on the precision benchmark it had no right finding on any train set; the
    // capitalised names it counts are often documented where they are used, or are not
    // environment variables at all (test-output markers such as `UNORDERED_START`).
    tags: [UNSCORED_TAG],
    category: 'missing_context',
    title: 'Environment variables referenced but no comprehensive list documented',
    summary:
      `Instruction files mention ${envVarNames.size} environment variable name(s) (e.g. ${examples}) ` +
      `but do not have a dedicated section listing all required variables. ` +
      `Agents and new developers cannot reliably set up the project without a complete env var reference.`,
    filePaths: files.map((f) => f.path),
    locations: [],
    evidence: [`${envVarNames.size} env-var-like names found: ${examples}…`],
    // #492: one finding per repository, however many names are found.
    ...measurementFingerprint('missing-context:env-var-list'),
    recommendation:
      'Add an "Environment Variables" or "Required Environment" section listing every required variable, ' +
      'its purpose, and a safe example value. A .env.example file reference also satisfies this check.',
    confidence: 0.6,
  };
}

// ── BUG-010: Copilot topic-silence check ──────────────────────────────────────

/**
 * Topics that agents commonly need guidance on. Each entry defines:
 *   - label:    Human-readable topic name (used in the issue title/summary)
 *   - patterns: At least one must match in a file for it to "cover" the topic
 *   - recommendation: Specific advice for the copilot-instructions.md author
 *
 * Only fires when at least one OTHER instruction file covers the topic —
 * the point is that copilot-instructions.md is the lone silent outlier.
 */
const CROSS_FILE_TOPICS: Array<{
  label: string;
  patterns: RegExp[];
  recommendation: string;
}> = [
  {
    label: 'file naming convention',
    patterns: [
      /\b(?:kebab-case|camelCase|camelcase|PascalCase|pascalcase|snake_case|naming\s+convention)\b/i,
    ],
    recommendation:
      'Add a file naming rule to copilot-instructions.md (e.g. "Use kebab-case for all ' +
      'files") so Copilot agents apply the same convention as the rest of the codebase.',
  },
];

/**
 * BUG-010: Detect when copilot-instructions.md is present but completely silent
 * on a topic that is covered — and possibly in conflict — across other files.
 *
 * Copilot also reads AGENTS.md (the nearest one) and a single CLAUDE.md or GEMINI.md
 * in the repository root (#185), so when any of those exists a convention documented
 * there is visible to it and the check stays silent. It only speaks when the other
 * files are ones Copilot does not read (Cursor or Windsurf rules, say).
 */
export function checkCopilotTopicSilences(files: InstructionFile[]): PromptCiIssue[] {
  const normalizedPath = (file: InstructionFile) => file.path.replace(/\\/g, '/').toLowerCase();
  const isRootCopilotFile = (file: InstructionFile) => {
    const normalized = normalizedPath(file);
    return normalized === '.github/copilot-instructions.md' ||
      normalized.endsWith('/.github/copilot-instructions.md');
  };
  const isCopilotInstructionFile = (file: InstructionFile) =>
    file.fileType === 'copilot' ||
    (normalizedPath(file).includes('/.github/instructions/') && normalizedPath(file).endsWith('.instructions.md'));

  const copilotFile = files.find(isRootCopilotFile);
  if (!copilotFile) return [];

  // Copilot reads AGENTS.md anywhere in the tree and a single CLAUDE.md / GEMINI.md at the repo root.
  const repoRoot = normalizedPath(copilotFile).slice(0, -'.github/copilot-instructions.md'.length);
  const copilotAlsoReads = files.some((f) => {
    // Only a file named AGENTS.md: Copilot does not read AGENT.md or Codex's
    // AGENTS.override.md, which are also typed 'agents' (pcic-k1t3.10).
    if (normalizedPath(f).split('/').pop() === 'agents.md') return true;
    const p = normalizedPath(f);
    return p === `${repoRoot}claude.md` || p === `${repoRoot}gemini.md`;
  });
  if (copilotAlsoReads) return [];

  const copilotFiles = files.filter(isCopilotInstructionFile);
  const otherFiles = files.filter((f) => !copilotFiles.includes(f));
  if (otherFiles.length === 0) return [];

  const issues: PromptCiIssue[] = [];

  for (const { label, patterns, recommendation } of CROSS_FILE_TOPICS) {
    const mentionedInOthers = otherFiles.some((f) =>
      patterns.some((p) => p.test(f.content)),
    );
    if (!mentionedInOthers) continue; // topic not documented anywhere — skip

    const mentionedInCopilot = copilotFiles.some((f) =>
      patterns.some((p) => p.test(f.content)),
    );
    if (mentionedInCopilot) continue; // copilot already covers it — skip

    issues.push({
      id: issueId(`copilot-topic-silence:${label}`),
      severity: 'info',
      category: 'missing_context',
      title: `copilot-instructions.md is silent on: ${label}`,
      summary:
        `Other instruction files document the ${label}, but Copilot instruction files ` +
        `do not mention it. Copilot does not read those other files, so it may have no guidance on this topic.`,
      filePaths: [copilotFile.path],
      locations: [{ filePath: copilotFile.path }],
      evidence: [
        `"${label}" is documented in other instruction files but absent from Copilot instruction files.`,
      ],
      recommendation,
      confidence: 0.6,
    });
  }

  return issues;
}

export function detectMissingContext(
  files: InstructionFile[],
  projectType: ProjectType,
  /**
   * #270: false when `files` is one agent's coverage group. The Copilot check
   * compares Copilot's files with other tools' files, so it needs every scanned
   * file and the caller runs it once on its own.
   */
  options: { copilotSilences?: boolean } = {},
): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];

  // ── Global checks (always run) ────────────────────────────────────────────
  const setupIssue = checkSetupCommands(files);
  if (setupIssue) issues.push(setupIssue);

  const securityIssue = checkSecurityRules(files);
  if (securityIssue) issues.push(securityIssue);

  // BUG-007: credential section present but security surface (scopes/validation/expiry) absent
  const credSurfaceIssue = checkCredentialSurface(files);
  if (credSurfaceIssue) issues.push(credSurfaceIssue);

  // BUG-008: security-sensitive keys referenced but no rotation / incident-response docs
  const secretRotationIssue = checkSecretRotation(files);
  if (secretRotationIssue) issues.push(secretRotationIssue);

  // BUG-009: env vars referenced but no comprehensive env var list / section
  const envVarIssue = checkEnvVarList(files);
  if (envVarIssue) issues.push(envVarIssue);

  // BUG-010: copilot-instructions.md missing topics covered by other files
  if (options.copilotSilences !== false) issues.push(...checkCopilotTopicSilences(files));

  // ── Project-type-specific checks ──────────────────────────────────────────
  if (projectType === 'auto' || projectType === 'unknown') return issues;

  if (!Object.hasOwn(PROJECT_TYPE_RULES, projectType)) return issues;
  const rules = PROJECT_TYPE_RULES[projectType as keyof typeof PROJECT_TYPE_RULES];

  const allContent = files.map((f) => f.content.toLowerCase()).join('\n');
  const present = rules.keywords.filter((kw) => keywordPresent(allContent, kw));

  if (present.length < rules.minimumPresent) {
    const exampleKeywords = rules.keywords.slice(0, 3).join(', ');
    issues.push({
      id: issueId(projectType),
      severity: 'warning',
      category: 'missing_context',
      title: `Missing ${rules.label}-specific context`,
      summary:
        `This appears to be a ${rules.label} project, but the instruction files do not mention ` +
        `any ${rules.label}-specific context (e.g. build commands, test runner, tooling).`,
      filePaths: files.map((f) => f.path),
      locations: [],
      evidence: [`No keywords found matching: ${exampleKeywords}…`],
      recommendation:
        `Add a section covering ${rules.label}-specific build commands, testing conventions, ` +
        `and common project patterns so AI assistants have enough context to help effectively.`,
      confidence: 0.75,
    });
  }

  return issues;
}
