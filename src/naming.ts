import * as fs from 'fs';
import * as path from 'path';
import { parseMeta } from './problemFile';

/** Java 要求文件名（不含扩展名）是一个合法标识符，否则 JDT 拒绝解析、断点绑不上。 */
export function isLegalJavaBaseName(base: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(base);
}

/** 一道题一个 package，避免多个 `class Solution` 在默认包里互相覆盖。 */
export function slugToPackage(base: string): string {
  const cleaned = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const withPrefix = /^[0-9]/.test(cleaned) ? `p${cleaned}` : cleaned;
  return withPrefix.length > 0 ? withPrefix : 'lc';
}

export interface MigrationPlan {
  from: string;
  to: string;
  folder: string;
  packageName: string;
  /** 是否需要在文件里插入 package 声明 */
  needsPackageLine: boolean;
}

/**
 * 规划一次「整理」：
 *   `1.two-sum/Solution.java`  ->  `p1_two_sum/Solution.java` + `package p1_two_sum;`
 * 这样 JDT 眼里的类型是全限定名，多个题目不再同名冲突。
 */
export function planMigration(fsPath: string, workspaceRoot: string, raw: string): MigrationPlan {
  const dir = path.dirname(fsPath);
  const fileBase = path.basename(fsPath, path.extname(fsPath));
  const sourceBase = fileBase === 'Solution' ? path.basename(dir) : fileBase;
  const packageName = slugToPackage(sourceBase);
  const folder = path.join(workspaceRoot, packageName);
  const hasPackage = /^\s*package\s+[\w.]+\s*;/m.test(raw);
  return {
    from: fsPath,
    to: path.join(folder, 'Solution.java'),
    folder,
    packageName,
    needsPackageLine: !hasPackage,
  };
}

export function executeMigration(plan: MigrationPlan): void {
  if (path.resolve(plan.from) === path.resolve(plan.to)) {
    return;
  }
  if (fs.existsSync(plan.to)) {
    throw new Error(`目标文件已存在：${plan.to}`);
  }
  fs.mkdirSync(plan.folder, { recursive: true });
  fs.renameSync(plan.from, plan.to);
  if (plan.needsPackageLine) {
    const content = fs.readFileSync(plan.to, 'utf8');
    if (!/^\s*package\s+[\w.]+\s*;/m.test(content)) {
      fs.writeFileSync(plan.to, `package ${plan.packageName};\n\n${content}`, 'utf8');
    }
  }
}

/** 当前文件是否需要整理（文件名非法，或缺少 package 声明）。 */
export function needsMigration(fsPath: string, raw: string): boolean {
  if (!fsPath.endsWith('.java')) {
    return false;
  }
  if (!/^\s*package\s+[\w.]+\s*;/m.test(raw)) {
    return true;
  }
  const base = path.basename(fsPath, '.java');
  return base !== 'Solution' && !isLegalJavaBaseName(base);
}

/** 找到同目录下所有「需要整理且是 LeetCode 题目」的 java 文件。 */
export function findMigratableFiles(dir: string): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const result: string[] = [];
  for (const name of entries) {
    if (!name.endsWith('.java')) {
      continue;
    }
    const full = path.join(dir, name);
    try {
      if (!fs.statSync(full).isFile()) {
        continue;
      }
      const head = fs.readFileSync(full, 'utf8').slice(0, 2000);
      const meta = parseMeta(head);
      const isProblem = Boolean(meta.id) || head.includes('@lc code=start');
      if (isProblem && needsMigration(full, head)) {
        result.push(full);
      }
    } catch {
      /* 忽略读不了的文件 */
    }
  }
  return result;
}
