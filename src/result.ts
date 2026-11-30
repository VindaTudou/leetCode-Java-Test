/** 解析 Runner 打印的标记行，并与题目里的期望输出比对。 */

export interface RunnerResult {
  output?: string;
  ms?: number;
  /** 非标记行的普通输出 */
  log: string;
}

const OUTPUT_MARK = '__LC_OUTPUT__';
const TIME_MARK = '__LC_TIME__';

export function parseRunnerOutput(stdout: string): RunnerResult {
  const log: string[] = [];
  let output: string | undefined;
  let ms: number | undefined;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line.startsWith(OUTPUT_MARK)) {
      output = line.slice(OUTPUT_MARK.length).trim();
      continue;
    }
    if (line.startsWith(TIME_MARK)) {
      const value = Number.parseFloat(line.slice(TIME_MARK.length).trim());
      if (!Number.isNaN(value)) {
        ms = value;
      }
      continue;
    }
    if (line.startsWith('Listening for transport dt_socket')) {
      continue;
    }
    if (line.trim() !== '') {
      log.push(line);
    }
  }
  return { output, ms, log: log.join('\n') };
}

export type CompareOutcome = 'match' | 'mismatch' | 'unknown';

/** 容错比对：数值允许 1e-5 误差，允许空白差异，允许 `1.0` 与 `1` 等价。 */
export function compareOutput(actual?: string, expected?: string): CompareOutcome {
  if (actual === undefined || expected === undefined) {
    return 'unknown';
  }
  const a = normalizeValue(actual);
  const b = normalizeValue(expected);
  if (a === undefined || b === undefined) {
    return actual.replace(/\s+/g, '') === expected.replace(/\s+/g, '') ? 'match' : 'mismatch';
  }
  return deepEqual(a, b) ? 'match' : 'mismatch';
}

function normalizeValue(text: string): unknown {
  const t = text.trim();
  if (!t) {
    return undefined;
  }
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(b));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return a === b;
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
