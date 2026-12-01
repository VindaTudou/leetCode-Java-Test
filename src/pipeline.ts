import * as fs from 'fs';
import * as path from 'path';
import { parseTestCases, TestCase } from './examples';
import { generateRunner, GenerateResult } from './generator';
import { parseProblemFile, ProblemFile } from './problemFile';
import { parseSkeleton, Skeleton, SkeletonError } from './skeleton';

export class PrepareError extends Error {}

export interface PreparedProblem {
  problem: ProblemFile;
  skeleton: Skeleton;
  cases: TestCase[];
  selected: TestCase;
  generated: GenerateResult;
  /** 这道题专属的目录（编译产物、copy 模式的副本） */
  workDir: string;
  /** 生成源码的共享目录（每次运行前重写，避免多个题目产生重复类名） */
  genDir: string;
  /** 启动用的主类（有 package 时是 a.b.__LcRunner） */
  mainClass: string;
  /** 编译输出目录 */
  outDir: string;
  /** 实际参与编译的源码文件（默认就是用户文件；copy 模式下是副本） */
  compileSource: string;
}

export interface PrepareOptions {
  /** 工作区里的临时目录根，例如 /path/.lcdebug */
  workRoot: string;
  /** 选择第几组用例（从 0 开始） */
  caseIndex?: number;
  /** 手动指定的用例输入（兜底） */
  manualInput?: string;
}

/** 生成产物目录名：用相对工作区的路径，避免多个题都叫 Solution.java 时撞车。 */
export function problemKey(fsPath: string, workRoot?: string): string {
  let rel = path.basename(fsPath, path.extname(fsPath));
  if (workRoot) {
    const root = path.dirname(workRoot);
    const relative = path.relative(root, fsPath);
    if (relative && !relative.startsWith('..')) {
      rel = relative.replace(/\.java$/, '');
    }
  }
  return rel.replace(/[\\/]/g, '__').replace(/[^\w.\-\u4e00-\u9fa5_]/g, '_');
}

export function prepareProblem(fsPath: string, raw: string, options: PrepareOptions): PreparedProblem {
  const problem = parseProblemFile(fsPath, raw);
  if (problem.description.trim() === '' && !options.manualInput) {
    // 描述为空时仍然允许：可能是自己写的文件
  }

  let skeleton: Skeleton;
  try {
    skeleton = parseSkeleton(problem.code);
  } catch (error) {
    if (error instanceof SkeletonError) {
      throw new PrepareError(error.message);
    }
    throw error;
  }
  if (/^\s*package\s+/m.test(problem.code)) {
    throw new PrepareError('暂不支持带 package 声明的文件，请把题目文件放在默认包下。');
  }

  const params = skeleton.kind === 'function' ? skeleton.mainClass.methods[0]?.params ?? [] : [];
  let cases: TestCase[];
  try {
    cases = parseTestCases(problem.description, params);
  } catch {
    cases = [];
  }
  if (options.manualInput) {
    const manual = manualCase(options.manualInput, skeleton);
    cases = [manual, ...cases];
  }
  if (cases.length === 0) {
    throw new PrepareError(
      '没能从题目描述里解析出测试用例：这个文件可能是旧版本生成的，没有题目描述注释。用 LeetCode 插件重新打开一次这道题（会自动写入描述），或者手动输入用例。',
    );
  }
  const index = Math.min(Math.max(options.caseIndex ?? 0, 0), cases.length - 1);
  const selected = cases[index];

  const packageName = problem.packageName;
  const generated = generateRunner({
    skeleton,
    testCase: selected,
    definesListNode: skeleton.definesListNode,
    definesTreeNode: skeleton.definesTreeNode,
    packageName,
  });

  const workDir = path.join(options.workRoot, problemKey(fsPath, options.workRoot));
  const genDir = packageName
    ? path.join(options.workRoot, 'gen', ...packageName.split('.'))
    : path.join(options.workRoot, 'gen');
  return {
    problem,
    skeleton,
    cases,
    selected,
    generated,
    workDir,
    genDir,
    outDir: path.join(workDir, 'out'),
    compileSource: fsPath,
    mainClass: packageName ? `${packageName}.__LcRunner` : '__LcRunner',
  };
}

function manualCase(input: string, skeleton: Skeleton): TestCase {
  // 延迟引入，避免循环依赖
  const { parseManualInput } = require('./examples') as typeof import('./examples');
  const params = skeleton.kind === 'function' ? skeleton.mainClass.methods[0]?.params ?? [] : [];
  return {
    args: parseManualInput(input, params),
    inputText: input,
    source: 'manual',
    index: 0,
  };
}

/** 由本扩展管理的生成文件名，重写前先清掉旧的，避免上一次的残留造成重复类。 */
const MANAGED_FILES = ['__LcRunner.java', '__Lc.java', 'ListNode.java', 'TreeNode.java'];

/**
 * 把生成的文件写到共享的 gen 目录（已存在则覆盖）。
 * 共享目录的好处：多个题目不会各自生成一份 __Lc，Java 语言服务器不会报「重复类」。
 */
export function writeGenerated(prepared: PreparedProblem): void {
  fs.mkdirSync(prepared.genDir, { recursive: true });
  for (const name of MANAGED_FILES) {
    const stale = path.join(prepared.genDir, name);
    if (fs.existsSync(stale)) {
      fs.rmSync(stale, { force: true });
    }
  }
  const files = [
    { fileName: prepared.generated.runnerFileName, content: prepared.generated.runnerSource },
    prepared.generated.helper,
    ...prepared.generated.supportFiles,
  ];
  for (const file of files) {
    fs.writeFileSync(path.join(prepared.genDir, file.fileName), file.content, 'utf8');
  }
}

/**
 * 把题解复制成 `<类名>.java` 再编译。
 * 用于用户写成 `public class Solution`（javac 要求文件名与类名一致）或 JDT 无法解析
 * `1.two-sum.java` 这种非法文件名的情况。断点会绑定到副本上。
 */
export function copySourceToLegalName(prepared: PreparedProblem): string {
  const target = path.join(prepared.workDir, `${prepared.skeleton.className}.java`);
  fs.mkdirSync(prepared.workDir, { recursive: true });
  fs.copyFileSync(prepared.problem.fsPath, target);
  prepared.compileSource = target;
  return target;
}

/** 需要参与 javac 的源码文件列表（题解源码 + 生成文件）。 */
export function sourcesFor(prepared: PreparedProblem): string[] {
  return [
    prepared.compileSource,
    path.join(prepared.genDir, prepared.generated.runnerFileName),
    path.join(prepared.genDir, prepared.generated.helper.fileName),
    ...prepared.generated.supportFiles.map((f) => path.join(prepared.genDir, f.fileName)),
  ];
}
