import type { RepoContext } from '../repo-context.js';
import type { PromptCiIssue } from '../types.js';
import { readTextWithinRoot } from '../ai-config.js';
import { treeFor } from '../repo-tree.js';
import { DOTNET_PROJECT_RE, repoMapOf, stackPresence } from '../repo-map.js';

export function detectDotnet(context: RepoContext): PromptCiIssue[] {
  const issues: PromptCiIssue[] = [];
  const { repoRoot, files } = context;

  // pcic-e6xa: the root listing comes from the scan's tree — see the note in
  // frameworks/go.ts.
  const tree = treeFor(context);
  const rootEntries = tree.entries(tree.root);
  const rootFiles = typeof rootEntries === 'string'
    ? []
    : [...rootEntries.values()].filter((e) => !e.isDirectory()).map((e) => e.name).sort();

  // Detect if dotnet project
  const hasDotnet = context.projectType === 'dotnet' ||
    rootFiles.some((f) => f.endsWith('.sln') || f.endsWith('.csproj'));

  const combinedContent = files.map(f => f.content).join('\n');
  const hasDotnetMentions = /\bdotnet\b|\.sln\b|\.csproj\b|\bxunit\b|\bnunit\b|\bmstest\b/i.test(combinedContent);

  if (!hasDotnet && !hasDotnetMentions) {
    return [];
  }

  // #411: a repository with no .sln or project file outside fixtures, docs, vendored
  // or hidden trees
  // is not a .NET project, however often its instructions mention .NET
  // (links to SDK samples, a vendored tool). An incomplete map keeps the mention rule.
  // `--project-type dotnet` is the user's word and wins.
  if (!context.projectTypeFromInput && stackPresence(repoMapOf(tree), (name) => DOTNET_PROJECT_RE.test(name)) === 'absent') return [];
  const allFilePaths = files.map(f => f.path);

  // 1. Missing dotnet build/test validation commands
  const hasDotnetCommands = /dotnet\s+(build|test|restore|run)/i.test(combinedContent);
  if (!hasDotnetCommands) {
    issues.push({
      id: 'dotnet-missing-validation-commands',
      severity: 'warning',
      category: 'structure',
      title: 'Missing .NET Validation Commands',
      summary: 'The project uses .NET, but instructions do not mention dotnet validation commands like "dotnet build" or "dotnet test".',
      filePaths: allFilePaths,
      locations: [],
      evidence: ['.NET detected, but no dotnet build/test commands found in instructions.'],
      recommendation: 'Add instructions telling the agent to run "dotnet build" and "dotnet test" to verify changes.',
      fixRecipe: 'Before saying work is complete, run dotnet build && dotnet test to verify changes.',
      confidence: 0.85,
    });
  }

  // 2. Framework target mismatch against project files
  // Let's find any csproj at the root to check target framework
  let targetFramework: string | undefined;
  try {
    const csprojFile = rootFiles.find(f => f.endsWith('.csproj'));
    if (csprojFile) {
      const csprojContent = readTextWithinRoot(repoRoot, csprojFile) ?? '';
      const match = /<TargetFramework>(.*?)<\/TargetFramework>/.exec(csprojContent);
      if (match) {
        targetFramework = match[1]?.trim();
      }
    }
  } catch {
    // ignore
  }

  if (targetFramework) {
    const isObsoleteMention = /\b(netcoreapp\d+\.\d+|net5\.0|netcore)\b/i.test(combinedContent);
    const isModernProject = /^net(?:[6-9]|[1-9]\d+)\.0/.test(targetFramework);
    if (isModernProject && isObsoleteMention) {
      issues.push({
        id: 'dotnet-obsolete-framework-reference',
        severity: 'warning',
        category: 'stale_instruction',
        title: '.NET Obsolete Framework Reference',
        summary: `The project targets modern .NET (${targetFramework}), but instructions still reference obsolete versions like .NET Core 3.1 or .NET 5.0.`,
        filePaths: allFilePaths,
        locations: [],
        evidence: [`Project targets ${targetFramework}; obsolete framework references found in instructions.`],
        recommendation: `Update instructions to reference the current target framework version (${targetFramework}).`,
        fixRecipe: `Target .NET ${targetFramework} as the framework for this project. Do not use legacy .NET Core 3.1 or .NET 5.0 APIs.`,
        confidence: 0.8,
      });
    }
  }

  return issues;
}
