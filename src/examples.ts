import { splitTopLevel } from './text';
import type { Param } from './skeleton';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface TestCase {
  /** 按方法参数顺序排列；设计题为 [操作数组, 参数数组] */
  args: JsonValue[];
  /** 题目描述里的「输出」，用于本地比对（可能为空） */
  expected?: string;
  inputText: string;
  source: 'testcase' | 'example' | 'manual';
  /** 示例编号，从 1 开始 */
  index: number;
}

export class TestCaseError extends Error {}

const EXAMPLE_HEAD = /^(?:示例|Example)\s*\d*\s*[:：]\s*/i;
const INPUT_HEAD = /^(?:输入|Input)\s*[:：]\s*/i;
const OUTPUT_HEAD = /^(?:输出|Output)\s*[:：]\s*/i;
const EXPLAIN_HEAD = /^(?:解释|Explanation)\s*[:：]\s*/i;

/** 把一段文本解析成 JSON 值（容错：单引号、裸单词、反引号包裹）。 */
export function parseJsonValue(text: string): { ok: boolean; value?: JsonValue } {
  const raw = text.trim().replace(/^`+|`+$/g, '').trim();
  if (!raw) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(raw) as JsonValue };
  } catch {
    /* 继续尝试 */
  }
  try {
    return { ok: true, value: JSON.parse(raw.replace(/'/g, '"')) as JsonValue };
  } catch {
    /* 继续尝试 */
  }
  if (/^[A-Za-z_$][\w$]*$/.test(raw)) {
    return { ok: true, value: raw };
  }
  return { ok: false };
}

/**
 * 从题目描述里解析测试用例。
 * 优先使用 `Testcase Example:`（判题机原始用例），其次解析「示例」块（带期望输出）。
 */
export function parseTestCases(description: string, params: Param[]): TestCase[] {
  const cases: TestCase[] = [];
  const fromExamples = parseExampleBlocks(description, params);
  cases.push(...fromExamples);
  const sample = parseTestcaseExample(description);
  if (sample) {
    // 原始用例没有期望输出；若和某个示例输入相同则不重复添加
    const dup = cases.some((c) => JSON.stringify(c.args) === JSON.stringify(sample.args));
    if (!dup) {
      cases.push(sample);
    }
  }
  return cases;
}

/** 解析 `Testcase Example:  [2,7,11,15]\n9`。 */
export function parseTestcaseExample(description: string): TestCase | undefined {
  const lines = description.split(/\r\n|\n|\r/);
  const idx = lines.findIndex((l) => /Testcase Example\s*[:：]/i.test(l));
  if (idx === -1) {
    return undefined;
  }
  const first = lines[idx].replace(/^.*?Testcase Example\s*[:：]\s*/i, '');
  const rest: string[] = [first];
  for (let i = idx + 1; i < lines.length && i <= idx + 4; i++) {
    const l = lines[i].trim();
    if (!l || EXAMPLE_HEAD.test(l) || /^@lc\b/.test(l)) {
      break;
    }
    rest.push(l);
  }
  const joined = rest.join('\n').trim();
  if (!joined) {
    return undefined;
  }
  // 用例里的换行既可能是真实的 \n，也可能是字面量 \\n
  const pieces = joined.split(/\\n|\n/).map((s) => s.trim()).filter((s) => s.length > 0);
  const args: JsonValue[] = [];
  for (const piece of pieces) {
    const parsed = parseJsonValue(piece);
    if (!parsed.ok) {
      return undefined;
    }
    args.push(parsed.value as JsonValue);
  }
  if (args.length === 0) {
    return undefined;
  }
  return { args, inputText: joined, source: 'testcase', index: 0 };
}

/** 解析「示例 1：输入：... 输出：...」块，可能有多组。 */
export function parseExampleBlocks(description: string, params: Param[]): TestCase[] {
  const lines = description.split(/\r\n|\n|\r/).map((l) => l.replace(/^\s*\*+\s?/, '').trim());
  const starts: number[] = [];
  lines.forEach((l, i) => {
    if (EXAMPLE_HEAD.test(l)) {
      starts.push(i);
    }
  });
  const cases: TestCase[] = [];
  for (let k = 0; k < starts.length; k++) {
    const from = starts[k];
    const to = k + 1 < starts.length ? starts[k + 1] : lines.length;
    const block = lines.slice(from, to);
    const parsed = parseExampleBlock(block, params, k + 1);
    if (parsed) {
      cases.push(parsed);
    }
  }
  return cases;
}

/** 「输出」之后遇到这些行说明示例已经结束。 */
const SECTION_HEAD = /^(?:进阶|提示|说明|注意|约束|数据范围|Constraints|Follow\s*-?\s*up|Note)\s*[:：]?/i;

function parseExampleBlock(block: string[], params: Param[], index: number): TestCase | undefined {
  let inputLines: string[] | undefined;
  let expectedLines: string[] | undefined;
  let mode: 'none' | 'input' | 'output' = 'none';

  for (const rawLine of block) {
    const line = rawLine.trim();
    if (INPUT_HEAD.test(line)) {
      mode = 'input';
      inputLines = [line.replace(INPUT_HEAD, '')];
      continue;
    }
    if (OUTPUT_HEAD.test(line)) {
      mode = 'output';
      expectedLines = [line.replace(OUTPUT_HEAD, '')];
      continue;
    }
    if (EXPLAIN_HEAD.test(line)) {
      mode = 'none';
      continue;
    }
    if (mode === 'output') {
      // 输出通常只有一行；空行或「进阶/提示」之类的标题表示结束
      if (line === '' || SECTION_HEAD.test(line)) {
        mode = 'none';
        continue;
      }
      expectedLines?.push(line);
      continue;
    }
    if (mode === 'input') {
      inputLines?.push(line);
    }
  }

  const inputText = (inputLines ?? []).join('\n').trim();
  if (!inputText) {
    return undefined;
  }
  const args = parseInputText(inputText, params);
  if (!args) {
    return undefined;
  }
  const expected = (expectedLines ?? []).map((l) => l.trim()).filter(Boolean).join('\n').trim();
  return { args, expected: expected || undefined, inputText, source: 'example', index };
}

/**
 * 把「输入」文本解析成参数值数组。
 * 支持三种形态：
 *   1. 带参数名：`nums = [2,7,11,15], target = 9`
 *   2. 按顺序：`[2,7,11,15], 9`
 *   3. 设计题两行：`["MyStack","push"]` + `[[],[1]]`
 */
export function parseInputText(text: string, params: Param[]): JsonValue[] | undefined {
  const lines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    return undefined;
  }

  // 设计题：两行 JSON 数组，第一行是字符串数组（操作名）
  if (lines.length >= 2) {
    const a = parseJsonValue(lines[0]);
    const b = parseJsonValue(lines[1]);
    if (
      a.ok &&
      b.ok &&
      Array.isArray(a.value) &&
      a.value.length > 0 &&
      a.value.every((v) => typeof v === 'string') &&
      Array.isArray(b.value)
    ) {
      return [a.value as JsonValue, b.value as JsonValue];
    }
  }

  const joined = lines.join(' ').trim();

  // 带参数名
  if (/[A-Za-z_$][\w$]*\s*=/.test(joined)) {
    const named = parseNamedArgs(joined);
    if (named) {
      if (params.length === 0) {
        return named.map((n) => n.value);
      }
      const ordered: JsonValue[] = [];
      for (const p of params) {
        const hit = named.find((n) => n.name === p.name);
        if (!hit) {
          return undefined;
        }
        ordered.push(hit.value);
      }
      return ordered;
    }
  }

  // 按位置
  const pieces = splitTopLevel(joined, ',');
  const values: JsonValue[] = [];
  for (const piece of pieces) {
    const parsed = parseJsonValue(piece);
    if (!parsed.ok) {
      return undefined;
    }
    values.push(parsed.value as JsonValue);
  }
  if (values.length === 0) {
    return undefined;
  }
  if (params.length > 0 && values.length !== params.length) {
    return undefined;
  }
  return values;
}

function parseNamedArgs(text: string): Array<{ name: string; value: JsonValue }> | undefined {
  const pieces = splitTopLevel(text, ',');
  const result: Array<{ name: string; value: JsonValue }> = [];
  for (const piece of pieces) {
    const m = /^([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$/.exec(piece.trim());
    if (!m) {
      return undefined;
    }
    const parsed = parseJsonValue(m[2]);
    if (!parsed.ok) {
      return undefined;
    }
    result.push({ name: m[1], value: parsed.value as JsonValue });
  }
  return result;
}

/** 手输/剪贴板兜底：只按「输入」文本解析（可能带 输入： 前缀）。 */
export function parseManualInput(text: string, params: Param[]): JsonValue[] {
  const cleaned = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.replace(INPUT_HEAD, '').trim())
    .filter((l) => l.length > 0)
    .join('\n');
  let args = parseInputText(cleaned, params);
  if (!args && !cleaned.includes('\n')) {
    // 输入框里没法换行，允许用字面量 \n 表示换行（设计题两行用例）
    args = parseInputText(cleaned.replace(/\\n/g, '\n'), params);
  }
  if (!args) {
    throw new TestCaseError('无法解析测试用例，请检查格式（示例：nums = [2,7,11,15], target = 9）');
  }
  return args;
}
