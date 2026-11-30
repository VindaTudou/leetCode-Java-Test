import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  attachDebugger,
  buildAttachConfiguration,
  describeMissingDebugger,
  detectDebugger,
  onSessionEnd,
} from './debug';
import { checkToolchain, compileJava, resolveToolchain, runJavaClass, startDebugJvm, Toolchain } from './java';
import { executeMigration, findMigratableFiles, needsMigration, planMigration } from './naming';
import {
  copySourceToLegalName,
  PreparedProblem,
  prepareProblem,
  PrepareError,
  sourcesFor,
  writeGenerated,
} from './pipeline';
import { looksLikeProblem } from './problemFile';
import { compareOutput, parseRunnerOutput } from './result';

const MAIN_CLASS = '__LcRunner';

let outputChannel: vscode.OutputChannel;
let activeJvm: import('child_process').ChildProcess | undefined;
let lastPrepared: PreparedProblem | undefined;

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('LeetCode 调试');

  context.subscriptions.push(
    outputChannel,
    vscode.commands.registerCommand('lcJavaDebug.debug', () => runProblem({ debug: true })),
    vscode.commands.registerCommand('lcJavaDebug.run', () => runProblem({ debug: false })),
    vscode.commands.registerCommand('lcJavaDebug.pickCase', () => pickCase()),
    vscode.commands.registerCommand('lcJavaDebug.showGenerated', () => showGenerated()),
    vscode.commands.registerCommand('lcJavaDebug.setup', () => setup()),
    vscode.commands.registerCommand('lcJavaDebug.migrate', () => migrateCurrent()),
    vscode.window.onDidChangeActiveTextEditor((editor) => updateContext(editor)),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document === vscode.window.activeTextEditor?.document) {
        updateContext(vscode.window.activeTextEditor);
      }
    }),
  );

  updateContext(vscode.window.activeTextEditor);
}

export function deactivate(): void {
  killJvm();
}

function killJvm(): void {
  if (activeJvm && activeJvm.exitCode === null && !activeJvm.killed) {
    activeJvm.kill('SIGTERM');
    setTimeout(() => {
      if (activeJvm && activeJvm.exitCode === null) {
        activeJvm.kill('SIGKILL');
      }
    }, 1500).unref?.();
  }
  activeJvm = undefined;
}

function updateContext(editor: vscode.TextEditor | undefined): void {
  let isProblem = false;
  try {
    isProblem = !!editor && editor.document.languageId === 'java' && looksLikeProblem(editor.document.getText());
  } catch {
    isProblem = false;
  }
  void vscode.commands.executeCommand('setContext', 'lcJavaDebug.isProblemFile', isProblem);
}

interface Configuration {
  workRootName: string;
  debuggerPreference: string;
  vmArgs: string[];
  compareExpected: boolean;
  toolchain: Toolchain;
}

function readConfiguration(): Configuration {
  const cfg = vscode.workspace.getConfiguration('leetcodeJavaDebug');
  const vmArgsRaw = cfg.get<string>('vmArgs', '').trim();
  return {
    workRootName: cfg.get<string>('workDirName', '.lcdebug') || '.lcdebug',
    debuggerPreference: cfg.get<string>('debuggerType', 'auto'),
    vmArgs: vmArgsRaw ? vmArgsRaw.split(/\s+/) : [],
    compareExpected: cfg.get<boolean>('compareExpected', true),
    toolchain: resolveToolchain(cfg.get<string>('javaPath', ''), cfg.get<string>('javacPath', '')),
  };
}

function workspaceRootFor(filePath: string): string {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
  return folder ? folder.uri.fsPath : path.dirname(filePath);
}

/** 准备阶段：读文件 -> 解析 -> 生成 Runner -> 编译。失败时返回 undefined 并已提示用户。 */
async function prepare(
  caseIndex?: number,
  options: { forceCopy?: boolean; depth?: number } = {},
): Promise<PreparedProblem | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'java') {
    void vscode.window.showWarningMessage('请先打开一道 Java 题解文件。');
    return undefined;
  }
  if (editor.document.isDirty) {
    await editor.document.save();
  }

  const cfg = readConfiguration();
  const filePath = editor.document.uri.fsPath;
  const raw = editor.document.getText();
  const configuredMode = vscode.workspace.getConfiguration('leetcodeJavaDebug').get<string>('compileMode', 'inplace');

  // Java 语言服务器只接受合法标识符做文件名，`1.two-sum.java` 会被它直接拒绝，断点因此绑不上。
  if (configuredMode !== 'copy' && !options.forceCopy && needsMigration(filePath) && (options.depth ?? 0) < 2) {
    const base = path.basename(filePath, '.java');
    const choice = await vscode.window.showWarningMessage(
      `文件名 ${base}.java 不是合法的 Java 标识符，Java 语言服务器无法解析它，断点会绑不上。建议整理成 ${base}/Solution.java。`,
      { modal: true },
      '整理并继续',
      '用副本模式调试',
    );
    if (choice === '整理并继续') {
      try {
        const plan = planMigration(filePath);
        executeMigration(plan);
        const doc = await vscode.workspace.openTextDocument(plan.to);
        await vscode.window.showTextDocument(doc);
        return prepare(caseIndex, { ...options, depth: (options.depth ?? 0) + 1 });
      } catch (error) {
        void vscode.window.showErrorMessage(`整理失败：${String(error)}`);
        return undefined;
      }
    }
    if (choice === '用副本模式调试') {
      options = { ...options, forceCopy: true };
    } else {
      return undefined;
    }
  }

  if (!looksLikeProblem(raw)) {
    const proceed = await vscode.window.showWarningMessage(
      '这个文件看起来不是 LeetCode 插件生成的题目文件（缺少 @lc 标记）。仍然要尝试调试吗？',
      '继续',
    );
    if (proceed !== '继续') {
      return undefined;
    }
  }

  const toolchain = checkToolchain(cfg.toolchain);
  if (!toolchain.ok) {
    void vscode.window.showErrorMessage(toolchain.error ?? 'JDK 不可用');
    return undefined;
  }

  let prepared: PreparedProblem;
  try {
    prepared = prepareProblem(filePath, raw, {
      workRoot: path.join(workspaceRootFor(filePath), cfg.workRootName),
      caseIndex,
    });
  } catch (error) {
    const message = error instanceof PrepareError ? error.message : String(error);
    void vscode.window.showErrorMessage(`无法准备调试：${message}`, '手动输入用例').then(async (choice) => {
      if (choice === '手动输入用例') {
        await promptManualInput();
      }
    });
    return undefined;
  }

  writeGenerated(prepared);
  const useCopy = options.forceCopy || configuredMode === 'copy';
  if (useCopy) {
    copySourceToLegalName(prepared);
  }
  lastPrepared = prepared;

  let compiled = await compileJava(cfg.toolchain, sourcesFor(prepared), prepared.outDir);
  if (compiled.code !== 0 && !useCopy && /should be declared in a file named/i.test(compiled.stderr)) {
    // public class 的文件名不匹配：自动退回到「复制成 类名.java」
    copySourceToLegalName(prepared);
    compiled = await compileJava(cfg.toolchain, sourcesFor(prepared), prepared.outDir);
    if (compiled.code === 0) {
      void vscode.window.showWarningMessage(
        '检测到 public class 与文件名不一致，已复制成 Solution.java 编译。断点请打在这份副本上（也可把它改成 `class Solution` 继续用原文件）。',
      );
    }
  }
  if (compiled.code !== 0) {
    showCompileError(compiled.stderr, prepared);
    return undefined;
  }
  return prepared;
}

function showCompileError(stderr: string, prepared: PreparedProblem): void {
  outputChannel.clear();
  outputChannel.appendLine('▶ 编译失败');
  outputChannel.appendLine(stderr.trim() || '(javac 没有输出错误信息)');
  outputChannel.appendLine('');
  outputChannel.appendLine(`生成的 Runner：${path.join(prepared.genDir, prepared.generated.runnerFileName)}`);
  outputChannel.show(true);
  const hint = /should be declared in a file named/i.test(stderr)
    ? 'Solution 类被声明成了 public，javac 要求文件名与类名一致。把 `public class Solution` 改成 `class Solution` 即可。'
    : '编译失败，详情见输出面板。';
  void vscode.window.showErrorMessage(hint, '查看输出').then((choice) => {
    if (choice === '查看输出') {
      outputChannel.show();
    }
  });
}

async function runProblem(options: { debug: boolean; caseIndex?: number }): Promise<void> {
  const prepared = await prepare(options.caseIndex);
  if (!prepared) {
    return;
  }
  if (options.debug) {
    await runWithDebugger(prepared);
  } else {
    await runWithoutDebugger(prepared);
  }
}

async function runWithoutDebugger(prepared: PreparedProblem): Promise<void> {
  const cfg = readConfiguration();
  const result = await runJavaClass(cfg.toolchain, prepared.outDir, MAIN_CLASS, cfg.vmArgs);
  report(prepared, result.stdout, result.stderr, result.code);
}

async function runWithDebugger(prepared: PreparedProblem): Promise<void> {
  const cfg = readConfiguration();
  const info = detectDebugger(cfg.debuggerPreference);
  if (!info) {
    void vscode.window
      .showErrorMessage(describeMissingDebugger(), '安装 Java 扩展包', '先直接运行')
      .then((choice) => {
        if (choice === '安装 Java 扩展包') {
          void vscode.commands.executeCommand('workbench.extensions.installExtension', 'redhat.java');
        } else if (choice === '先直接运行') {
          void runWithoutDebugger(prepared);
        }
      });
    return;
  }

  const vm = await startDebugJvm(cfg.toolchain, prepared.outDir, MAIN_CLASS, cfg.vmArgs);
  activeJvm = vm.child;
  let exited = false;
  vm.child.once('exit', () => {
    exited = true;
  });

  try {
    const winner = await Promise.race([
      vm.ready.then(() => 'ready' as const),
      new Promise<'exit'>((resolve) => vm.child.once('exit', () => resolve('exit'))),
    ]);
    if (winner === 'exit' || exited) {
      throw new Error(`JVM 启动后立即退出：\n${vm.output()}`);
    }
  } catch (error) {
    killJvm();
    void vscode.window.showErrorMessage(`无法启动调试 JVM：${String(error)}`);
    return;
  }

  const config = buildAttachConfiguration({
    type: info.type,
    port: vm.port,
    sourceDirs: [path.dirname(prepared.problem.fsPath), prepared.workDir, prepared.genDir],
    filePath: prepared.problem.fsPath,
    name: `LeetCode 调试 - ${path.basename(prepared.problem.fsPath)}`,
  });

  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(prepared.problem.fsPath));
  const attach = await attachDebugger(folder, config, 20000);
  if (!attach.ok) {
    killJvm();
    void vscode.window
      .showErrorMessage(`${attach.error ?? 'attach 失败'}（调试器：${info.label}）`, '先直接运行', '查看输出')
      .then((choice) => {
        if (choice === '先直接运行') {
          void runWithoutDebugger(prepared);
        } else if (choice === '查看输出') {
          outputChannel.show();
        }
      });
    return;
  }

  outputChannel.appendLine(`▶ 已启动调试会话（${info.label}，端口 ${vm.port}）`);
  const hasBreakpoint = vscode.debug.breakpoints.some(
    (bp) => bp instanceof vscode.SourceBreakpoint && bp.location.uri.fsPath === prepared.problem.fsPath,
  );
  if (!hasBreakpoint) {
    void vscode.window.showInformationMessage('调试已启动，但这个文件里还没有断点，程序会直接跑完。');
  }
  const disposable = onSessionEnd(info.type, vm.port, () => {
    disposable.dispose();
    const text = vm.output();
    killJvm();
    report(prepared, text, '', 0);
  });
}

/** 打印运行/调试结果。 */
function report(prepared: PreparedProblem, stdout: string, stderr: string, code: number): void {
  const cfg = readConfiguration();
  const parsed = parseRunnerOutput(stdout);
  outputChannel.appendLine('');
  outputChannel.appendLine(`▶ ${path.basename(prepared.problem.fsPath)}（${labelOfCase(prepared)}）`);
  outputChannel.appendLine(`▶ 输入：${prepared.selected.inputText.replace(/\s*\n\s*/g, ' ⏎ ')}`);
  if (parsed.output !== undefined) {
    outputChannel.appendLine(`▶ 输出：${parsed.output}`);
  } else {
    outputChannel.appendLine('▶ 输出：(没有拿到结果)');
  }
  if (cfg.compareExpected && prepared.selected.expected) {
    const outcome = compareOutput(parsed.output, prepared.selected.expected);
    const icon = outcome === 'match' ? '✅ 通过' : outcome === 'mismatch' ? '❌ 不匹配' : '⚠️ 无法比较';
    outputChannel.appendLine(`▶ 期望：${prepared.selected.expected}  ${icon}`);
  }
  if (parsed.ms !== undefined) {
    outputChannel.appendLine(`▶ 用时：${parsed.ms.toFixed(3)} ms`);
  }
  if (code !== 0) {
    outputChannel.appendLine(`▶ 进程退出码：${code}`);
  }
  if (stderr.trim()) {
    outputChannel.appendLine('▶ 标准错误：');
    outputChannel.appendLine(stderr.trim());
  }
  if (parsed.log) {
    outputChannel.appendLine('▶ 程序输出：');
    outputChannel.appendLine(parsed.log);
  }
  outputChannel.show(true);
}

function labelOfCase(prepared: PreparedProblem): string {
  const c = prepared.selected;
  if (c.source === 'testcase') {
    return 'Testcase Example';
  }
  if (c.source === 'manual') {
    return '手动输入';
  }
  return `示例 ${c.index}`;
}

async function pickCase(): Promise<void> {
  const prepared = await prepare();
  if (!prepared) {
    return;
  }
  if (prepared.cases.length === 1) {
    void vscode.window.showInformationMessage('这道题只解析出一组用例。');
    return;
  }
  const items: Array<vscode.QuickPickItem & { caseIndex: number }> = prepared.cases.map((c, index) => ({
    label: `$(beaker) 用例 ${index + 1}（${c.source === 'testcase' ? 'Testcase Example' : c.source === 'manual' ? '手动' : '示例'}）`,
    description: c.inputText.replace(/\s*\n\s*/g, ' ⏎ ').slice(0, 90),
    caseIndex: index,
  }));
  const picked = await vscode.window.showQuickPick(items, { title: '选择要运行的测试用例' });
  if (!picked) {
    return;
  }
  const next = await prepare(picked.caseIndex);
  if (next) {
    await runWithDebugger(next);
  }
}

async function promptManualInput(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return;
  }
  const clipboard = await vscode.env.clipboard.readText();
  const input = await vscode.window.showInputBox({
    title: '手动输入测试用例',
    prompt: '例如：nums = [2,7,11,15], target = 9（可以从题目的「示例」里复制）',
    value: clipboard.includes('=') || clipboard.trim().startsWith('[') ? clipboard.trim() : '',
    ignoreFocusOut: true,
  });
  if (!input) {
    return;
  }
  const filePath = editor.document.uri.fsPath;
  const cfg = readConfiguration();
  try {
    const prepared = prepareProblem(filePath, editor.document.getText(), {
      workRoot: path.join(workspaceRootFor(filePath), cfg.workRootName),
      manualInput: input,
    });
    writeGenerated(prepared);
    const compiled = await compileJava(cfg.toolchain, sourcesFor(prepared), prepared.outDir);
    if (compiled.code !== 0) {
      showCompileError(compiled.stderr, prepared);
      return;
    }
    await runWithDebugger(prepared);
  } catch (error) {
    void vscode.window.showErrorMessage(String(error));
  }
}

async function showGenerated(): Promise<void> {
  const prepared = lastPrepared ?? (await prepare());
  if (!prepared) {
    return;
  }
  const uri = vscode.Uri.file(path.join(prepared.genDir, prepared.generated.runnerFileName));
  if (!fs.existsSync(uri.fsPath)) {
    void vscode.window.showWarningMessage('还没有生成 Runner，请先运行一次。');
    return;
  }
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
}


/** 把 LeetCode 插件以后生成的 Java 题解改成「每题一个目录 + Solution.java」。 */
async function configureLeetCodeFilePath(interactive: boolean): Promise<boolean> {
  const leetcodeCfg = vscode.workspace.getConfiguration('leetcode');
  const current = (leetcodeCfg.get<Record<string, unknown>>('filePath') ?? {}) as Record<string, unknown>;
  const javaCfg = (current.java ?? {}) as Record<string, unknown>;
  if (String(javaCfg.filename ?? '').includes('Solution')) {
    return true;
  }
  if (interactive) {
    const answer = await vscode.window.showInformationMessage(
      '要把 LeetCode 插件以后生成的 Java 题解改成「每题一个目录 + Solution.java」吗？（Java 语言服务器只认合法文件名）',
      '设置',
      '跳过',
    );
    if (answer !== '设置') {
      return false;
    }
  }
  const merged = {
    ...current,
    java: { ...javaCfg, folder: '${id}.${kebab-case-name}', filename: 'Solution.${ext}' },
  };
  const target = vscode.workspace.workspaceFolders?.length
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
  await leetcodeCfg.update('filePath', merged, target);
  return true;
}

/** 手动整理：1.two-sum.java -> 1.two-sum/Solution.java */
async function migrateCurrent(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'java') {
    void vscode.window.showWarningMessage('请先打开一道 Java 题解文件。');
    return;
  }
  const filePath = editor.document.uri.fsPath;
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, '.java');
  const siblings = findMigratableFiles(dir);

  if (!needsMigration(filePath)) {
    if (siblings.length > 0) {
      const answer = await vscode.window.showInformationMessage(
        `当前文件名没问题，但同目录还有 ${siblings.length} 个文件名不合法的题目，要一起整理吗？`,
        '整理其余',
        '不用',
      );
      if (answer === '整理其余') {
        await migrateFiles(siblings);
      }
    } else {
      void vscode.window.showInformationMessage('当前文件名已经是合法的 Java 文件名，不需要整理。');
    }
    return;
  }

  const items: vscode.QuickPickItem[] = [
    { label: '只整理当前文件', description: `${base}.java → ${base}/Solution.java` },
  ];
  if (siblings.length > 1) {
    items.push({
      label: `整理这个目录下的全部 ${siblings.length} 个`,
      description: siblings.map((f) => path.basename(f)).join('、').slice(0, 80),
    });
  }
  const picked = await vscode.window.showQuickPick(items, { title: '整理成可调试的目录结构' });
  if (!picked) {
    return;
  }
  const targets = picked.label.startsWith('只整理') ? [filePath] : siblings;
  const moved = await migrateFiles(targets);
  await configureLeetCodeFilePath(false);
  const first = moved[0];
  if (first) {
    const doc = await vscode.workspace.openTextDocument(first);
    await vscode.window.showTextDocument(doc);
  }
  void vscode.window.showInformationMessage(
    `已整理 ${moved.length} 个文件。断点现在可以直接打在 Solution.java 里了。`,
  );
}

async function migrateFiles(files: string[]): Promise<string[]> {
  const moved: string[] = [];
  for (const file of files) {
    try {
      const plan = planMigration(file);
      executeMigration(plan);
      moved.push(plan.to);
    } catch (error) {
      void vscode.window.showErrorMessage(`整理 ${path.basename(file)} 失败：${String(error)}`);
    }
  }
  return moved;
}

async function setup(): Promise<void> {
  const steps: string[] = [];
  const cfg = vscode.workspace.getConfiguration('leetcode');
  const showComment = cfg.get<boolean>('showCommentDescription', false);
  if (!showComment) {
    const choice = await vscode.window.showInformationMessage(
      '建议开启 leetcode.showCommentDescription，这样题目描述（含示例输入输出）会写进题解文件，扩展才能自动拿到测试用例。',
      '帮我开启',
      '跳过',
    );
    if (choice === '帮我开启') {
      const target = vscode.workspace.workspaceFolders?.length
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
      await cfg.update('showCommentDescription', true, target);
      steps.push('已开启 leetcode.showCommentDescription（重新拉取题目后生效）。');
    }
  } else {
    steps.push('leetcode.showCommentDescription 已开启。');
  }

  const toolchain = checkToolchain(readConfiguration().toolchain);
  steps.push(toolchain.ok ? `JDK 可用：${toolchain.javaVersion ?? ''}` : `JDK 不可用：${toolchain.error}`);

  const debuggerInfo = detectDebugger(readConfiguration().debuggerPreference);
  if (debuggerInfo) {
    steps.push(`调试器可用：${debuggerInfo.label}`);
  } else {
    const install = await vscode.window.showWarningMessage(describeMissingDebugger(), '安装 Extension Pack for Java');
    if (install) {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', 'redhat.java');
    }
    steps.push('未找到 Java 调试器。');
  }

  const filePathConfigured = await configureLeetCodeFilePath(true);
  if (filePathConfigured) {
    steps.push('LeetCode 插件会按「每题一个目录 + Solution.java」生成题解。');
  }

  outputChannel.clear();
  outputChannel.appendLine('▶ 环境检查');
  for (const step of steps) {
    outputChannel.appendLine(`  · ${step}`);
  }
  outputChannel.appendLine('');
  outputChannel.appendLine('提示：把 .lcdebug/ 加入 .gitignore，避免把生成的调试文件提交上去。');
  outputChannel.show(true);
}
