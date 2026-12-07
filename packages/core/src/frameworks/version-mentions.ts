/**
 * Shared by the Ruby and PHP packs (#282): "Ruby 3.2" / "PHP 8.1" mentions in
 * instruction files, at major.minor precision, in file order.
 */
import type { InstructionFile } from '../types.js';

export type VersionMention = { file: InstructionFile; version: number[]; index: number };

/** Every match of `re` (global, two capture groups: major and minor) in each file. */
export function versionMentions(files: readonly InstructionFile[], re: RegExp): VersionMention[] {
  const out: VersionMention[] = [];
  for (const file of files) {
    for (const m of file.content.matchAll(re)) out.push({ file, version: [Number(m[1]), Number(m[2])], index: m.index });
  }
  return out;
}

/** 1-based line of a character offset. */
export function lineAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}
