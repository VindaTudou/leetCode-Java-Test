import { stripComments } from './text';

export interface LcMeta {
  app?: string;
  id?: string;
  lang?: string;
}

export interface ProblemFile {
  /** 文件绝对路径 */
  fsPath: string;
  /** 原始内容 */
  raw: string;
  /** `@lc app=leetcode.cn id=1 lang=java` 里解析出的元信息 */
  meta: LcMeta;
  /** code=start 之前的全部内容（题目描述注释），已去掉注释装饰字符 */
  description: string;
  /** 代码区原文（保留注释） */
  codeRaw: string;
  /** 代码区（已去掉注释，行号基本保留） */
  code: string;
  /** 是否包含 `@lc code=start` 标记 */
  hasMarkers: boolean;
  /** 文件里声明的 package（没有则为 undefined） */
  packageName?: string;
}

/**
 * 解析一个 LeetCode 题解文件。
 * leetcode-cli 生成的格式：
 *   /*
 *    * @lc app=leetcode.cn id=1 lang=java
 *    * ...
 *    *\/
 *   // @lc code=start
 *   class Solution { ... }
 *   // @lc code=end
 */
export function parseProblemFile(fsPath: string, raw: string): ProblemFile {
  const lines = raw.split(/\r\n|\n|\r/);
  const startIdx = lines.findIndex((l) => l.includes('@lc code=start'));
  const endIdx = lines.findIndex((l) => l.includes('@lc code=end'));
  const hasMarkers = startIdx !== -1;

  let description = '';
  let codeRaw: string;
  if (hasMarkers) {
    description = lines.slice(0, startIdx).join('\n');
    codeRaw = lines.slice(startIdx + 1, endIdx === -1 ? lines.length : endIdx).join('\n');
  } else {
    codeRaw = raw;
  }

  const code = stripComments(codeRaw);
  return {
    fsPath,
    raw,
    meta: parseMeta(raw),
    description: cleanCommentBlock(description),
    codeRaw,
    code,
    hasMarkers,
    // package 声明在 @lc 标记之外，所以从整份文件里找
    packageName: parsePackage(stripComments(raw)),
  };
}

/** 从 `@lc app=... id=... lang=...` 行解析元信息。 */
export function parseMeta(raw: string): LcMeta {
  const line = raw.split(/\r\n|\n|\r/).find((l) => l.includes('@lc app='));
  const meta: LcMeta = {};
  if (!line) {
    return meta;
  }
  for (const token of line.split(/\s+/)) {
    const eq = token.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = token.slice(0, eq).replace(/^[^\w]+/, '');
    const value = token.slice(eq + 1).trim();
    if (key === 'app' || key === 'id' || key === 'lang') {
      meta[key] = value;
    }
  }
  return meta;
}

/** 去掉块注释的边框（`/*`、` * `、`*\/`），让描述文本可以直接用正则匹配。 */
export function cleanCommentBlock(text: string): string {
  if (!text.trim()) {
    return '';
  }
  const out = text.split(/\r\n|\n|\r/).map((line) => {
    let l = line;
    l = l.replace(/^\s*\/\*+\s?/, '');
    l = l.replace(/^\s*\*+\/?\s?/, '');
    l = l.replace(/^\s*\/\/+\s?/, '');
    l = l.replace(/\s*\*\/\s*$/, '');
    return l;
  });
  return out.join('\n').trim();
}

/** 判断当前文件是否是一个 LeetCode 题解文件。 */
export function looksLikeProblem(raw: string): boolean {
  return raw.includes('@lc app=') || raw.includes('@lc code=start');
}

/** 从代码区里取 `package a.b;`。 */
export function parsePackage(code: string): string | undefined {
  const m = /^\s*package\s+([\w.]+)\s*;/m.exec(code);
  return m ? m[1] : undefined;
}
