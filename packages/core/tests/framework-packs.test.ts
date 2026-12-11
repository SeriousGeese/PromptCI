import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import { runFrameworkPacks } from '../src/framework-packs.js';
import { emptyAiConfigFiles } from '../src/ai-config.js';
import type { InstructionFile } from '../src/types.js';
import type { RepoContext } from '../src/repo-context.js';
import { RepoTree } from '../src/repo-tree.js';
import { stackPresence } from '../src/repo-map.js';

vi.mock('node:fs');

/**
 * pcic-e6xa: the framework probes ask the scan's tree what the repository
 * holds, not `fs.existsSync`. These tests name those paths directly through a
 * complete `knownPaths` inventory (pcic-csf), so the fixture IS the file list
 * each probe sees and no filesystem call is made at all.
 */
function tree(...knownPaths: string[]): RepoTree {
  return new RepoTree('/repo', { knownPaths, knownPathsComplete: true });
}

function makeFile(content: string, filePath = '/repo/CLAUDE.md'): InstructionFile {
  return {
    path: filePath,
    fileType: 'claude',
    content,
    sections: [],
    lineCount: content.split('\n').length,
    charCount: content.length,
    estimatedTokens: Math.round(content.length / 4),
  };
}

const mockContext: RepoContext = {
  repoRoot: '/repo',
  files: [],
  projectType: 'typescript',
  manifests: {},
  packageJson: {
    packageManagerName: 'pnpm',
    scripts: {},
    dependencies: {},
    devDependencies: {},
    peerDependencies: {},
    lockfiles: [],
  },
  workflows: { files: [], commands: [] },
  aiConfig: emptyAiConfigFiles(),
  metrics: {
    estimatedInstructionTokens: 0,
    instructionFileCount: 0,
    largestInstructionFiles: [],
  },
};

describe('Framework Packs', () => {
  describe('Next.js Pack', () => {
    it('flags missing App Router guidance when app/ exists', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('app/page.tsx'),
        packageJson: { ...mockContext.packageJson, dependencies: { 'next': '14.0.0' } },
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'nextjs-missing-app-router-guidance')).toBe(true);
    });

    it('flags missing App Router guidance for an apps/web Next.js app', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('apps/web/next.config.ts', 'apps/web/src/app/page.tsx'),
        files: [makeFile('# Rules\nUse TypeScript.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'nextjs-missing-app-router-guidance')).toBe(true);
    });

    it('flags stale Pages Router guidance when only app/ exists', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('app/page.tsx'),
        packageJson: { ...mockContext.packageJson, dependencies: { 'next': '14.0.0' } },
        files: [makeFile('# Rules\nUse getStaticProps for data fetching.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'nextjs-stale-pages-router-guidance')).toBe(true);
    });

    it('does not flag when guidance is present', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('app/page.tsx'),
        packageJson: { ...mockContext.packageJson, dependencies: { 'next': '14.0.0' } },
        files: [makeFile('# Rules\nUse App Router and Server Components.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id.startsWith('nextjs'))).toBe(false);
    });
  });

  describe('Python Pack', () => {
    it('flags missing pytest guidance when pytest in deps', () => {
      const context: RepoContext = {
        ...mockContext,
        manifests: { pyproject: 'dependencies = ["pytest"]' },
        files: [makeFile('# Rules\nUse Python.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'python-missing-pytest-guidance')).toBe(true);
    });

    it('flags missing pytest guidance from requirements.txt content in context (no disk I/O)', () => {
      // BUG-004: requirements.txt is read into manifests.requirements while the
      // RepoContext is built; the detector reads that content, not the disk.
      const context: RepoContext = {
        ...mockContext,
        manifests: { requirements: 'pytest==8.0.0\nrequests\n' },
        files: [makeFile('# Rules\nUse Python.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'python-missing-pytest-guidance')).toBe(true);
    });

    it('flags multiple environment managers', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Pipfile', 'environment.yml'),
        files: [],
      };
      const issues = runFrameworkPacks(context);
      const envIssue = issues.find(i => i.id === 'python-multiple-env-managers');
      expect(envIssue).toBeDefined();
      const normalizedPaths = envIssue!.filePaths.map((p) => p.replace(/\\/g, '/'));
      expect(normalizedPaths).toContain('/repo/Pipfile');
      expect(normalizedPaths).toContain('/repo/environment.yml');
    });

    it('does not flag when pytest guidance is present', () => {
      const context: RepoContext = {
        ...mockContext,
        manifests: { pyproject: 'dependencies = ["pytest"]' },
        files: [makeFile('# Rules\nRun tests with pytest.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'python-missing-pytest-guidance')).toBe(false);
    });
  });

  describe('Unity Pack', () => {
    it('flags missing Unity guidance when assets exist', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Assets/Scripts/Player.cs', 'ProjectSettings/ProjectVersion.txt'),
        projectType: 'unity',
        files: [makeFile('# Rules\nUse C#.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'unity-missing-monobehaviour-guidance')).toBe(true);
      expect(issues.some(i => i.id === 'unity-missing-serialization-guidance')).toBe(true);
      expect(issues.some(i => i.id === 'unity-missing-test-guidance')).toBe(true);
    });

    it('flags missing MonoBehaviour lifecycle guidance for a bare MonoBehaviour mention', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Assets/Scripts/Player.cs', 'ProjectSettings/ProjectVersion.txt'),
        projectType: 'unity',
        files: [makeFile('# Rules\nMonoBehaviour components exist. Use [SerializeField]. Run Unity Test Runner.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'unity-missing-monobehaviour-guidance')).toBe(true);
    });

    it('does not flag when Unity guidance is present', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Assets/Scripts/Player.cs', 'ProjectSettings/ProjectVersion.txt'),
        projectType: 'unity',
        files: [makeFile('# Rules\nAvoid empty Update in MonoBehaviour. Expose via SerializeField. Test in Play Mode.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id.startsWith('unity'))).toBe(false);
    });

    it('FW2: still flags missing serialization guidance when the only Unity signal is a bare "prefab" mention', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Assets/Scripts/Player.cs', 'ProjectSettings/ProjectVersion.txt'),
        projectType: 'unity',
        files: [makeFile('# Rules\nWe use prefabs for reusable UI components.')],
      };
      const issues = runFrameworkPacks(context);
      // Old bug: the bare word "prefab" both enabled the Unity pack AND
      // satisfied the serialization-guidance check with the SAME match, so
      // this warning could never fire when "prefab" was the only signal.
      expect(issues.some(i => i.id === 'unity-missing-serialization-guidance')).toBe(true);
    });

    it('FW2: does NOT flag serialization guidance when real prefab-safety guidance is present', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Assets/Scripts/Player.cs', 'ProjectSettings/ProjectVersion.txt'),
        projectType: 'unity',
        files: [makeFile('# Rules\nFollow prefab safety rules: never edit .meta files manually.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'unity-missing-serialization-guidance')).toBe(false);
    });
  });

  describe('.NET Pack', () => {
    it('flags missing validation commands and obsolete framework refs', () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => '<TargetFramework>net8.0</TargetFramework>');
      const context: RepoContext = {
        ...mockContext,
        tree: tree('MyProj.csproj'),
        projectType: 'dotnet',
        files: [makeFile('# Rules\nTarget netcoreapp3.1 API version.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'dotnet-missing-validation-commands')).toBe(true);
      expect(issues.some(i => i.id === 'dotnet-obsolete-framework-reference')).toBe(true);
    });

    it('does not flag when dotnet commands and current framework version are correct', () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => '<TargetFramework>net8.0</TargetFramework>');
      const context: RepoContext = {
        ...mockContext,
        tree: tree('MyProj.csproj'),
        projectType: 'dotnet',
        files: [makeFile('# Rules\nTarget net8.0 as framework. Before finishing run dotnet build && dotnet test.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id.startsWith('dotnet'))).toBe(false);
    });

    it('flags obsolete framework refs for a net10.0 project', () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => '<TargetFramework>net10.0</TargetFramework>');
      const context: RepoContext = {
        ...mockContext,
        tree: tree('MyProj.csproj'),
        projectType: 'dotnet',
        files: [makeFile('# Rules\nTarget netcoreapp3.1 API version. Run dotnet build && dotnet test.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'dotnet-obsolete-framework-reference')).toBe(true);
    });
  });

  describe('Go Pack', () => {
    it('flags missing Go testing commands when go.mod exists', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('go.mod'),
        files: [makeFile('# Rules\nWrite Go code.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'go-missing-testing-commands')).toBe(true);
    });

    it('does not treat cargo test as go test', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('go.mod'),
        files: [makeFile('# Rules\nRun cargo test before merging.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'go-missing-testing-commands')).toBe(true);
    });

    it('does not flag when go test is in instructions', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('go.mod'),
        files: [makeFile('# Rules\nRun go test ./... before merge.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id.startsWith('go'))).toBe(false);
    });

    it('FW1: does NOT enable the Go pack for prose like "let\'s go build something" with no go.mod', () => {
      const context: RepoContext = {
        ...mockContext,
        tree: tree('services/api/go.mod'), // a module, but none at the root
        files: [makeFile("# Rules\nOkay, let's go build something great today!")],
      };
      const issues = runFrameworkPacks(context);
      // Old bug: `\bgo\s+(build|test|run|get|mod)\b` matched "go build" inside
      // this sentence, enabling the whole Go pack in a non-Go repo.
      expect(issues.some(i => i.id.startsWith('go'))).toBe(false);
    });

    it('FW1: still enables the Go pack for a backtick-quoted go command with no root go.mod', () => {
      const context: RepoContext = {
        ...mockContext,
        // #411: a go.mod below the root; with none anywhere the pack stays off (see below).
        tree: tree('services/api/go.mod'),
        files: [makeFile('# Rules\nRun `go build ./...` to compile.')],
      };
      const issues = runFrameworkPacks(context);
      // "go build" is backtick-quoted (a command context), so it should still
      // count as a real Go signal and enable the pack.
      expect(issues.some(i => i.id === 'go-missing-testing-commands')).toBe(true);
    });
  });

  describe('stack presence by location (#411)', () => {
    const goMention = makeFile('# Rules\nRun `go build ./...` to compile.');
    const dotnetMention = makeFile('# Rules\nSee the [.NET samples](https://github.com/x/samples-dotnet) and `dotnet` docs.');
    const ids = (t: RepoTree, files: InstructionFile[]) => runFrameworkPacks({ ...mockContext, tree: t, files }).map((i) => i.id);

    it('a mention alone does not make a repository with no project file a Go or .NET project', () => {
      expect(ids(tree('Makefile', 'main.c'), [goMention]).some((id) => id.startsWith('go-'))).toBe(false);
      expect(ids(tree('go.work.sum'), [dotnetMention]).some((id) => id.startsWith('dotnet-'))).toBe(false);
    });

    it('a project file under docs, fixtures or vendored code does not count', () => {
      expect(ids(tree('internal/testdata/m/go.mod', 'doc/demo/go.mod'), [goMention]).some((id) => id.startsWith('go-'))).toBe(false);
      expect(ids(tree('docs/samples/App.csproj', 'third_party/tool/Tool.sln'), [dotnetMention]).some((id) => id.startsWith('dotnet-'))).toBe(false);
      expect(ids(tree('vendor/crate/Cargo.toml'), [makeFile('# Rules\nRun `cargo build`.')]).some((id) => id.startsWith('rust-'))).toBe(false);
    });

    it('a project file in a source directory still enables the pack', () => {
      expect(ids(tree('src/App/App.csproj'), [dotnetMention])).toContain('dotnet-missing-validation-commands');
      expect(ids(tree('crates/core/Cargo.toml'), [makeFile('# Rules\nRun `cargo build`.')])).toContain('rust-missing-verification-commands');
    });

    it('a project only under samples or examples neither proves nor rules out the stack', () => {
      expect(ids(tree('samples/Product/Product.csproj'), [dotnetMention])).toContain('dotnet-missing-validation-commands');
      expect(ids(tree('examples/hello/go.mod'), [goMention])).toContain('go-missing-testing-commands');
    });

    it('honours an explicit --project-type dotnet', () => {
      const issues = runFrameworkPacks({ ...mockContext, projectType: 'dotnet', projectTypeFromInput: true, tree: tree('run.sh'), files: [makeFile('# Rules\nKeep it small.')] });
      expect(issues.map((i) => i.id)).toContain('dotnet-missing-validation-commands');
    });

    it('a linked project file is never read as absent', () => {
      const linkedRoot = new Map([['.', { dir: '.', files: [], linked: ['go.mod'] }]]);
      expect(stackPresence({ dirs: linkedRoot, incomplete: false, foreign: false, unfetched: [] }, (n) => n === 'go.mod')).toBe('unknown');
    });

    it('says unknown, never absent, when the map did not see the whole tree', () => {
      const isGoMod = (name: string) => name === 'go.mod';
      expect(stackPresence({ dirs: new Map(), incomplete: true, foreign: false, unfetched: [] }, isGoMod)).toBe('unknown');
      expect(stackPresence({ dirs: new Map(), incomplete: false, foreign: false, unfetched: [] }, isGoMod)).toBe('absent');
      const hidden = new Map([['.github/tool', { dir: '.github/tool', files: ['go.mod'], linked: [] }]]);
      expect(stackPresence({ dirs: hidden, incomplete: false, foreign: false, unfetched: [] }, isGoMod)).toBe('absent');
    });
  });

  describe('Rust Pack', () => {
    it('flags missing cargo verification and rust version mismatch', () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => 'rust-version = "1.75"');
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Cargo.toml'),
        files: [makeFile('# Rules\nRust 1.70 is standard.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'rust-missing-verification-commands')).toBe(true);
      expect(issues.some(i => i.id === 'rust-version-mismatch')).toBe(true);
    });

    it('does not flag when cargo commands and MSRV are aligned', () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => 'rust-version = "1.75"');
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Cargo.toml'),
        files: [makeFile('# Rules\nRust 1.75 is the MSRV. Run cargo clippy && cargo test.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id.startsWith('rust'))).toBe(false);
    });

    it('does not flag semver patch differences when major.minor MSRV matches', () => {
      vi.mocked(fs.readFileSync).mockImplementation(() => 'rust-version = "1.82.0"');
      const context: RepoContext = {
        ...mockContext,
        tree: tree('Cargo.toml'),
        files: [makeFile('# Rules\nRust 1.82 is the MSRV. Run cargo clippy && cargo test.')],
      };
      const issues = runFrameworkPacks(context);
      expect(issues.some(i => i.id === 'rust-version-mismatch')).toBe(false);
    });
  });
});
