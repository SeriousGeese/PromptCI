import { describe, it, expect } from 'vitest';
import * as path from 'node:path';
import * as os from 'node:os';
import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { detectProjectType, detectProjectTypeFromContent } from '../src/project-type.js';
import type { InstructionFile } from '../src/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(__dirname, '../../../examples');

describe('detectProjectType', () => {
  it('fixture-unity: detects "unity"', async () => {
    const result = await detectProjectType(path.join(FIXTURES, 'fixture-unity'));
    expect(result).toBe('unity');
  });

  it('fixture-basic: detects "typescript" (has package.json)', async () => {
    const result = await detectProjectType(path.join(FIXTURES, 'fixture-basic'));
    expect(result).toBe('typescript');
  });

  it('empty/unknown directory: returns "unknown" without throwing', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-test-'));
    try {
      const result = await detectProjectType(tmp);
      expect(result).toBe('unknown');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('non-existent directory: returns "unknown" without throwing', async () => {
    const result = await detectProjectType(
      path.join(os.tmpdir(), 'promptci-does-not-exist-xyzzy'),
    );
    expect(result).toBe('unknown');
  });

  it('nextjs: detects "nextjs" when next.config.js is present', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-nextjs-'));
    try {
      await fs.writeFile(path.join(tmp, 'package.json'), '{}');
      await fs.writeFile(path.join(tmp, 'next.config.js'), 'module.exports = {}');
      const result = await detectProjectType(tmp);
      expect(result).toBe('nextjs');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  // #556: an app/ or pages/ directory beside a package.json is Next.js only when a
  // package.json declares `next` (or a next.config.* is there).
  const layout = async (files: Record<string, string>, run: (root: string) => Promise<void>) => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-nextjs-layout-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        await fs.mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
        await fs.writeFile(path.join(tmp, rel), content);
      }
      await run(tmp);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  };

  for (const dir of ['app', 'pages']) {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      it(`nextjs: detects "nextjs" via ${dir}/ beside a package.json with next in ${field}`, async () => {
        await layout(
          { 'package.json': JSON.stringify({ [field]: { next: '^16.0.0' } }), [`${dir}/index.tsx`]: '' },
          async (root) => expect(await detectProjectType(root)).toBe('nextjs'),
        );
      });
    }

    it(`nextjs: ${dir}/ beside a package.json without next is "typescript" (#556)`, async () => {
      await layout(
        { 'package.json': JSON.stringify({ devDependencies: { vite: '^7.0.0' } }), [`${dir}/index.html`]: '' },
        async (root) => expect(await detectProjectType(root)).toBe('typescript'),
      );
    });

    it(`nextjs: detects "nextjs" when ${dir}/ carries its own package.json declaring next`, async () => {
      await layout(
        { 'package.json': '{}', [`${dir}/package.json`]: JSON.stringify({ dependencies: { next: '^16.0.0' } }) },
        async (root) => expect(await detectProjectType(root)).toBe('nextjs'),
      );
    });

    it(`nextjs: detects "nextjs" when ${dir}/ carries its own next.config.*`, async () => {
      await layout(
        { 'package.json': '{}', [`${dir}/next.config.mjs`]: 'export default {};' },
        async (root) => expect(await detectProjectType(root)).toBe('nextjs'),
      );
    });

    it(`nextjs: ${dir}/ with its own package.json for another bundler is not Next.js (#556)`, async () => {
      await layout(
        { 'package.json': '{}', [`${dir}/package.json`]: JSON.stringify({ devDependencies: { vite: '^7.0.0' } }) },
        async (root) => expect(await detectProjectType(root)).toBe('typescript'),
      );
    });
  }

  it('nextjs: a next dependency with no app/ or pages/ and no next.config.* stays "typescript"', async () => {
    await layout(
      { 'package.json': JSON.stringify({ dependencies: { next: '^16.0.0' } }) },
      async (root) => expect(await detectProjectType(root)).toBe('typescript'),
    );
  });

  it('nextjs: a package.json that is not valid JSON, or not an object, declares nothing', async () => {
    for (const manifest of ['{ "dependencies": { "next": ', '[]', 'null', '{"dependencies":"next"}', '{"scripts":{"next":"next dev"}}']) {
      await layout(
        { 'package.json': manifest, 'pages/index.html': '' },
        async (root) => expect(await detectProjectType(root), manifest).toBe('typescript'),
      );
    }
  });

  it('nextjs: a Go project with npm packaging and a pages/ site is not Next.js (#556)', async () => {
    await layout(
      { 'package.json': '{"bin":{"tool":"bin/tool.js"}}', 'go.mod': 'module example.com/tool\n', 'pages/index.html': '' },
      async (root) => expect(await detectProjectType(root)).toBe('go'),
    );
  });

  // #567: a package.json with no TypeScript evidence does not outrank another
  // language's root marker; with evidence it still does.
  const PACKAGING = JSON.stringify({
    bin: { tool: 'bin/tool.js' },
    scripts: { postinstall: 'node scripts/install.js' },
    optionalDependencies: { 'tool-linux-x64': '1.0.0' },
  });
  const OTHER_MARKERS: Array<[string, string]> = [
    ['go.mod', 'go'],
    ['Cargo.toml', 'rust'],
    ['pyproject.toml', 'python'],
    ['requirements.txt', 'python'],
    ['Pipfile', 'python'],
    ['environment.yml', 'python'],
    ['setup.py', 'python'],
  ];

  for (const [marker, type] of OTHER_MARKERS) {
    it(`${type}: a packaging-only package.json beside ${marker} is "${type}" (#567)`, async () => {
      await layout(
        { 'package.json': PACKAGING, [marker]: '' },
        async (root) => expect(await detectProjectType(root)).toBe(type),
      );
    });

    it(`typescript: a package.json declaring typescript beside ${marker} stays "typescript"`, async () => {
      await layout(
        { 'package.json': JSON.stringify({ devDependencies: { typescript: '^5.6.0' } }), [marker]: '' },
        async (root) => expect(await detectProjectType(root)).toBe('typescript'),
      );
    });
  }

  for (const evidence of [
    'tsconfig.json',
    'tsconfig.base.json',
    'tsconfig.build.json',
    'vite.config.ts',
    'index.mts',
    'index.cts',
    'src/index.ts',
    'src/App.tsx',
  ]) {
    it(`typescript: ${evidence} beside a package.json and a go.mod stays "typescript" (#567)`, async () => {
      await layout(
        { 'package.json': PACKAGING, 'go.mod': 'module example.com/tool\n', [evidence]: '' },
        async (root) => expect(await detectProjectType(root)).toBe('typescript'),
      );
    });
  }

  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    it(`typescript: typescript in ${field} beside a go.mod stays "typescript" (#567)`, async () => {
      await layout(
        { 'package.json': JSON.stringify({ [field]: { typescript: '^5.6.0' } }), 'go.mod': '' },
        async (root) => expect(await detectProjectType(root)).toBe('typescript'),
      );
    });
  }

  it('go: what is not TypeScript evidence leaves a go.mod project "go" (#567)', async () => {
    const notEvidence: Array<Record<string, string>> = [
      { 'package.json': JSON.stringify({ devDependencies: { prettier: '^3.0.0', husky: '^9.0.0' } }) },
      { 'package.json': JSON.stringify({ scripts: { typescript: 'tsc' } }) },
      { 'package.json': '{ "devDependencies": { "typescript": ' },
      { 'package.json': '[]' },
      { 'package.json': PACKAGING, 'index.js': '', 'src/index.js': '' },
      { 'package.json': PACKAGING, 'jsconfig.json': '{}', 'tsconfig.json.bak': '' },
      { 'package.json': PACKAGING, 'web/tsconfig.json': '{}', 'web/src/index.ts': '' },
      { 'package.json': PACKAGING, 'src/lib/index.ts': '' },
    ];
    for (const files of notEvidence) {
      await layout(
        { ...files, 'go.mod': 'module example.com/tool\n' },
        async (root) => expect(await detectProjectType(root), JSON.stringify(Object.keys(files))).toBe('go'),
      );
    }
  });

  it('typescript: tsconfig.json beside a go.mod, with no package.json, stays "typescript"', async () => {
    await layout(
      { 'tsconfig.json': '{}', 'go.mod': '' },
      async (root) => expect(await detectProjectType(root)).toBe('typescript'),
    );
  });

  it('go: TypeScript files with no package.json and no tsconfig.json do not outrank a go.mod', async () => {
    await layout(
      { 'tsconfig.base.json': '{}', 'gen.ts': '', 'go.mod': '' },
      async (root) => expect(await detectProjectType(root)).toBe('go'),
    );
  });

  it('typescript: a package.json alone, with no TypeScript evidence, is still "typescript"', async () => {
    await layout(
      { 'package.json': PACKAGING, 'index.js': '' },
      async (root) => expect(await detectProjectType(root)).toBe('typescript'),
    );
  });

  it('unity and dotnet markers still come before another language\'s marker', async () => {
    await layout(
      { 'package.json': PACKAGING, 'go.mod': '', 'App.sln': '' },
      async (root) => expect(await detectProjectType(root)).toBe('dotnet'),
    );
  });

  it('dotnet: detects "dotnet" when a .sln file is present', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-dotnet-'));
    try {
      await fs.writeFile(path.join(tmp, 'MyApp.sln'), '');
      const result = await detectProjectType(tmp);
      expect(result).toBe('dotnet');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('dotnet: detects "dotnet" when a .csproj file is present', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-dotnet-csproj-'));
    try {
      await fs.writeFile(path.join(tmp, 'MyLib.csproj'), '<Project/>');
      const result = await detectProjectType(tmp);
      expect(result).toBe('dotnet');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('typescript: tsconfig.json alone (no package.json) detects "typescript"', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-ts-'));
    try {
      await fs.writeFile(path.join(tmp, 'tsconfig.json'), '{}');
      const result = await detectProjectType(tmp);
      expect(result).toBe('typescript');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  // Regression: a root package.json (dropped by JS tooling like husky/prettier)
  // must not shadow the more specific Unity/.NET markers.

  it('unity: package.json + Assets/ProjectVersion.txt detects "unity" (not typescript)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-unity-pkg-'));
    try {
      await fs.writeFile(path.join(tmp, 'package.json'), '{"devDependencies":{"prettier":"*"}}');
      await fs.mkdir(path.join(tmp, 'Assets'));
      await fs.mkdir(path.join(tmp, 'ProjectSettings'));
      await fs.writeFile(
        path.join(tmp, 'ProjectSettings', 'ProjectVersion.txt'),
        'm_EditorVersion: 6000.0.0f1',
      );
      const result = await detectProjectType(tmp);
      expect(result).toBe('unity');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('dotnet: package.json + *.sln detects "dotnet" (not typescript)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-dotnet-pkg-'));
    try {
      await fs.writeFile(path.join(tmp, 'package.json'), '{"devDependencies":{"husky":"*"}}');
      await fs.writeFile(path.join(tmp, 'MyApp.sln'), '');
      const result = await detectProjectType(tmp);
      expect(result).toBe('dotnet');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('typescript: plain package.json (no unity/dotnet markers) detects "typescript"', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'promptci-ts-pkg-'));
    try {
      await fs.writeFile(path.join(tmp, 'package.json'), '{"name":"plain"}');
      const result = await detectProjectType(tmp);
      expect(result).toBe('typescript');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('detectProjectTypeFromContent', () => {
  function file(content: string): InstructionFile {
    return {
      path: 'AGENTS.md',
      fileType: 'agents',
      content,
      sections: [],
      lineCount: content.split('\n').length,
      charCount: content.length,
      estimatedTokens: Math.round(content.length / 4),
    };
  }

  // The content fallback must use the same dotnet-before-typescript ordering as
  // the file-system probe: .NET instructions commonly mention JS tooling
  // (npm run, jest for docs sites, husky), and those broad typescript signals
  // must not shadow the specific .NET ones.
  it('classifies a .NET repo that also mentions JS tooling as "dotnet"', () => {
    const result = detectProjectTypeFromContent([
      file('Build with dotnet build MyApp.sln. Run npm run docs for the docs site. Tests use xunit.'),
    ]);
    expect(result).toBe('dotnet');
  });

  it('classifies pure JS tooling content as "typescript"', () => {
    const result = detectProjectTypeFromContent([
      file('Run npm run build and vitest. tsconfig strict mode is required.'),
    ]);
    expect(result).toBe('typescript');
  });
});
