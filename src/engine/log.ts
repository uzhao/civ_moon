import type { GameState, LogEntry } from '../types.ts';

const KEEP = 240;

/** 写入大事记。civ=-1 表示所有人可见。 */
export function log(s: GameState, civ: number, tone: LogEntry['tone'], text: string, tile = -1): void {
  s.log.push({ turn: s.turn, civ, tone, text, tile });
  if (s.log.length > KEEP) s.log.splice(0, s.log.length - KEEP);
}
