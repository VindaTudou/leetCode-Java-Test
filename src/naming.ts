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
  // 优先用 @lc id 生成 p128 这种稳定包名（题目名是中文时也能用）
  const meta = parseMeta(raw);
  const packageName = meta.id ? `p${meta.id}` : slugToPackage(sourceBase);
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

/** 比较两份代码是否「实质相同」（忽略 package / import 行与空白）。 */
function normalizeForCompare(text: string): string {
  return text
    .split(/\r\n|\n|\r/)
    .filter((line) => !/^\s*package\s/.test(line) && !/^\s*import\s/.test(line))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim();
}

export function executeMigration(plan: MigrationPlan): void {
  if (path.resolve(plan.from) === path.resolve(plan.to)) {
    ensureFileHeader(plan.to, plan.needsPackageLine ? plan.packageName : undefined);
    return;
  }
  fs.mkdirSync(plan.folder, { recursive: true });

  if (fs.existsSync(plan.to)) {
    const existing = fs.readFileSync(plan.to, 'utf8');
    const incoming = fs.readFileSync(plan.from, 'utf8');
    if (normalizeForCompare(existing) === normalizeForCompare(incoming)) {
      // 同一份代码，删掉重复的那份
      fs.rmSync(plan.from, { force: true });
      ensureFileHeader(plan.to, plan.needsPackageLine ? plan.packageName : undefined);
      return;
    }
    // 内容不同：先备份旧文件，再覆盖
    const backupDir = path.join(path.dirname(plan.folder), '.lcdebug', 'backup');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(plan.to, path.join(backupDir, `${path.basename(plan.folder)}-${Date.now()}.java`));
  }

  fs.renameSync(plan.from, plan.to);
  ensureFileHeader(plan.to, plan.needsPackageLine ? plan.packageName : undefined);
}

/**
 * 补上 package 与 `import java.util.*;`。
 * LeetCode 判题机自带 java.util 的隐式导入，本地 javac 没有，所以要补。
 * import 放在 `// @lc code=start` 之前，不会被提交上去。
 */
export function ensureFileHeader(filePath: string, packageName?: string): void {
  let content = fs.readFileSync(filePath, 'utf8');
  let changed = false;

  if (packageName && !/^\s*package\s+[\w.]+\s*;/m.test(content)) {
    content = `package ${packageName};\n\n${content}`;
    changed = true;
  }
  if (!/^\s*import\s+java\.util\.\*;/m.test(content)) {
    const lines = content.split('\n');
    const marker = lines.findIndex((l) => l.includes('@lc code=start'));
    const insertAt = marker >= 0 ? marker : 0;
    lines.splice(insertAt, 0, 'import java.util.*;', '');
    content = lines.join('\n');
    changed = true;
  }
  if (changed) {
    fs.writeFileSync(filePath, content, 'utf8');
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
