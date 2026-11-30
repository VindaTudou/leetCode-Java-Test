import * as fs from 'fs';
import * as path from 'path';
import { parseMeta } from './problemFile';

/** Java 要求文件名（不含扩展名）是一个合法标识符，否则 JDT 拒绝解析、断点绑不上。 */
export function isLegalJavaBaseName(base: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(base);
}

export function needsMigration(fsPath: string): boolean {
  return fsPath.endsWith('.java') && !isLegalJavaBaseName(path.basename(fsPath, '.java'));
}

export interface MigrationPlan {
  from: string;
  to: string;
  folder: string;
}

/**
 * 规划一次「整理」：`1.two-sum.java` -> `1.two-sum/Solution.java`。
 * 目录名沿用原来的 basename，正好等于 LeetCode 插件模板 `${id}.${kebab-case-name}` 的结果。
 */
export function planMigration(fsPath: string): MigrationPlan {
  const dir = path.dirname(fsPath);
  const base = path.basename(fsPath, path.extname(fsPath));
  const folder = path.join(dir, base);
  return { from: fsPath, to: path.join(folder, 'Solution.java'), folder };
}

export function executeMigration(plan: MigrationPlan): void {
  if (fs.existsSync(plan.to)) {
    throw new Error(`目标文件已存在：${plan.to}`);
  }
  fs.mkdirSync(plan.folder, { recursive: true });
  fs.renameSync(plan.from, plan.to);
}

/** 找到同目录下所有「文件名非法且是 LeetCode 题目」的 java 文件。 */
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
    if (!needsMigration(full)) {
      continue;
    }
    try {
      if (!fs.statSync(full).isFile()) {
        continue;
      }
      const head = fs.readFileSync(full, 'utf8').slice(0, 2000);
      const meta = parseMeta(head);
      const isProblem = Boolean(meta.id) || head.includes('@lc code=start');
      if (isProblem) {
        result.push(full);
      }
    } catch {
      /* 忽略读不了的文件 */
    }
  }
  return result;
}
