import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RepoContext } from '../src/repo-context.js';
import type { InstructionFile } from '../src/types.js';
import { ctx } from './ai-config-helpers.js';

/**
 * #520: the hand-built context of `ctx`, plus what a scan adds for the skills detector: each
 * discovered SKILL.md as a scanned on-demand file. The detector judges that text and never reads
 * a SKILL.md from disk, so a context without it has no skill to judge. `buildRepoContext` is what
 * a real scan uses; skills-load-model-520.test.ts covers it.
 */
export function skillCtx(repoRoot: string, policy?: { include?: string[]; exclude?: string[] }): RepoContext {
  const base = ctx(repoRoot, policy);
  const onDemandFiles: InstructionFile[] = base.aiConfig.skills.map((relativePath) => {
    const absPath = path.join(repoRoot, relativePath);
    const content = fs.readFileSync(absPath, 'utf8');
    return {
      path: absPath,
      relativePath,
      fileType: 'skill',
      content,
      sections: [],
      lineCount: content.split('\n').length,
      charCount: content.length,
      estimatedTokens: Math.round(content.length / 4),
    };
  });
  return { ...base, onDemandFiles };
}
