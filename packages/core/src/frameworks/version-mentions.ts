/**
 * Shared by the JVM, Ruby and PHP packs (#282): "Ruby 3.2" / "PHP 8.1" mentions in
 * instruction files, at major.minor precision, in file order.
 */
import type { InstructionFile } from '../types.js';

/** `floor`: the mention is a minimum ("PHP 8.1+", "Ruby 3.2 or later"), not an exact version. */
export type VersionMention = { file: InstructionFile; version: number[]; floor: boolean; index: number };

/** "11+", "11 or later", "11 and newer". */
const FLOOR_AFTER_RE = /^(?:\+|\s{0,3}(?:or|and)\s{1,3}(?:later|newer|above|higher|up)\b)/i;
/** "at least Java 11", "minimum PHP 8.1". */
const FLOOR_BEFORE_RE = /\b(?:at\s+least|minimum(?:\s+of)?)\s{1,3}$/i;

/** Whether the match at [start, end) of `content` is worded as a minimum. */
export function isFloorMention(content: string, start: number, end: number): boolean {
  return FLOOR_AFTER_RE.test(content.slice(end, end + 16)) || FLOOR_BEFORE_RE.test(content.slice(Math.max(0, start - 20), start));
}

/** Every match of `re` (global, two capture groups: major and minor) in each file. */
export function versionMentions(files: readonly InstructionFile[], re: RegExp): VersionMention[] {
  const out: VersionMention[] = [];
  for (const file of files) {
    for (const m of file.content.matchAll(re)) {
      const floor = isFloorMention(file.content, m.index, m.index + m[0].length);
      out.push({ file, version: [Number(m[1]), Number(m[2])], floor, index: m.index });
    }
  }
  return out;
}

/** 1-based line of a character offset. */
export function lineAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}
