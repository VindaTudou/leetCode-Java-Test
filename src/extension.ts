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
import { parseTestCases } from './examples';
import { executeMigration, findMigratableFiles, needsMigration, planMigration } from './naming';
import { parseProblemFile } from './problemFile';
import { parseSkeleton } from './skeleton';
import {
  copySourceToLegalName,
  PreparedProblem,
  prepareProblem,
  PrepareError,
  problemKey,
  sourcesFor,
  writeGenerated,
} from './pipeline';
import { looksLikeProblem } from './problemFile';
import { compareOutput, parseRunnerOutput } from './result';


let outputChannel: vscode.OutputChannel;
let logFilePath: string | undefined;
let statusBarItem: vscode.StatusBarItem | undefined;
let preferredEditor: vscode.TextEditor | undefined;
/** 调试期间临时摘掉的其它文件断点，会话结束后恢复 */
let hiddenBreakpoints: vscode.Breakpoint[] = [];
let activeJvm: import('child_process').ChildProcess | undefined;
let lastPrepared: PreparedProblem | undefined;

export function activate(context: vscode.ExtensionContext): void {
  outputChannel = vscode.window.createOutputChannel('LeetCode 调试');
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.text = '$(debug-alt) LeetCode';
  statusBarItem.tooltip = '调试当前题目（F5）';
  statusBarItem.command = 'lcJavaDebug.debug';

  context.subscriptions.push(
    statusBarItem,
    vscode.languages.registerCodeLensProvider({ language: 'java' }, new LcCodeLensProvider()),
    outputChannel,
    vscode.commands.registerCommand('lcJavaDebug.debug', () => runProblem({ debug: true })),
    vscode.commands.registerCommand('lcJavaDebug.run', () => runProblem({ debug: false })),
    vscode.commands.registerCommand('lcJavaDebug.pickCase', () => pickCase()),
    vscode.commands.registerCommand('lcJavaDebug.customCase', () => customCase()),
    vscode.commands.registerCommand('lcJavaDebug.showGenerated', () => showGenerated()),
    vscode.commands.registerCommand('lcJavaDebug.setup', () => setup()),
    vscode.commands.registerCommand('lcJavaDebug.migrate', () => migrateCurrent()),
    vscode.window.onDidChangeActiveTextEditor(() => updateContext()),
    vscode.window.onDidChangeVisibleTextEditors(() => updateContext()),
    vscode.workspace.onDidOpenTextDocument(() => updateContext()),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document === vscode.window.activeTextEditor?.document) {
        updateContext();
      }
    }),
  );

  // 启动时编辑器可能还没恢复完，多补几次，避免 context key 一直是 false 导致 F5 落到默认调试
  updateContext();
  for (const delay of [200, 800, 2000]) {
    setTimeout(() => updateContext(), delay);
  }
  logActivation(context);
  warnIfStaleBuild(context);
  void ensureWorkspaceGenerateSettings();
}

/** 在题解文件顶部放三个可点的 CodeLens，避免用户找不到入口。 */
class LcCodeLensProvider implements vscode.CodeLensProvider {
  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!document.uri.fsPath.endsWith('.java')) {
      return [];
    }
    let isProblem = false;
    try {
      isProblem = looksLikeProblem(document.getText());
    } catch {
      isProblem = false;
    }
    if (!isProblem) {
      return [];
    }
    // 放在 `// @lc code=end` 上方：不挡题目描述，也不挡类声明
    const lines = document.getText().split(/\r\n|\n|\r/);
    const endLine = lines.findIndex((l) => l.includes('@lc code=end'));
    const anchor = endLine >= 0 ? endLine : 0;
    const top = new vscode.Range(anchor, 0, anchor, 0);
    return [
      new vscode.CodeLens(top, {
        title: '$(debug-alt) 默认用例调试',
        command: 'lcJavaDebug.debug',
        tooltip: '用题目里的默认用例断点调试（F5）',
      }),
      new vscode.CodeLens(top, {
        title: '$(play) 默认用例运行',
        command: 'lcJavaDebug.run',
        tooltip: '用默认用例跑一遍并比对期望输出（Ctrl+F5）',
      }),
      new vscode.CodeLens(top, {
        title: '$(edit) 自定义用例调试…',
        command: 'lcJavaDebug.customCase',
        tooltip: '自己填一组测试用例再调试（会记住上次输入）',
      }),
      new vscode.CodeLens(top, {
        title: '$(beaker) 选择用例',
        command: 'lcJavaDebug.pickCase',
        tooltip: '在多组默认用例之间切换',
      }),
    ];
  }
}

export function deactivate(): void {
  killJvm();
  restoreBreakpoints();
}

/** 同时写输出面板和文件，方便事后排查（面板内容不会被 VSCode 持久化）。 */
function log(line: string): void {
  outputChannel.appendLine(line);
  if (!logFilePath) {
    return;
  }
  try {
    fs.appendFileSync(logFilePath, `[${new Date().toISOString()}] ${line}\n`, 'utf8');
  } catch {
    /* 日志写失败不影响主流程 */
  }
}

/**
 * 只保留当前文件的断点。
 * 多个题目都叫 class Solution（默认包），JDT 无法区分，别的题上残留的断点
 * 会绑到当前这道题的 Solution 上，表现为「调试 two-sum 却跳到 reverse 的文件」。
 */
function isolateBreakpoints(currentFile: string): number {
  if (!vscode.workspace.getConfiguration('leetcodeJavaDebug').get<boolean>('isolateBreakpoints', true)) {
    return 0;
  }
  restoreBreakpoints();
  const others = vscode.debug.breakpoints.filter(
    (bp) => bp instanceof vscode.SourceBreakpoint && bp.location.uri.fsPath !== currentFile,
  );
  if (others.length > 0) {
    hiddenBreakpoints = others;
    vscode.debug.removeBreakpoints(others);
  }
  return others.length;
}

function restoreBreakpoints(): void {
  if (hiddenBreakpoints.length === 0) {
    return;
  }
  const pending = hiddenBreakpoints;
  hiddenBreakpoints = [];
  vscode.debug.addBreakpoints(pending);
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

function activeProblemEditor(): vscode.TextEditor | undefined {
  const candidates = [vscode.window.activeTextEditor, ...(vscode.window.visibleTextEditors ?? [])].filter(
    (e): e is vscode.TextEditor => e !== undefined,
  );
  for (const candidate of candidates) {
    if (isProblemEditor(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function isProblemEditor(editor: vscode.TextEditor): boolean {
  // 不只看 languageId：刚打开文件时它可能还没就绪，用扩展名兜底
  const isJava = editor.document.languageId === 'java' || editor.document.uri.fsPath.endsWith('.java');
  if (!isJava) {
    return false;
  }
  try {
    return looksLikeProblem(editor.document.getText());
  } catch {
    return false;
  }
}

/** 命令入口诊断：无论后面走哪条分支，先落一行日志。 */
function diagCommand(name: string): void {
  try {
    const roots = new Set<string>();
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (root) {
      roots.add(root);
    }
    const editor = vscode.window.activeTextEditor;
    if (editor) {
      const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri);
      if (folder) {
        roots.add(folder.uri.fsPath);
      }
    }
    for (const dir of roots) {
      const target = path.join(dir, '.lcdebug');
      fs.mkdirSync(target, { recursive: true });
      fs.appendFileSync(
        path.join(target, 'activation.log'),
        `[${new Date().toISOString()}] ${name} active=${editor?.document.uri.fsPath ?? 'none'} lang=${editor?.document.languageId ?? 'none'} isProblem=${String(editor ? looksLikeProblem(editor.document.getText()) : false)}\n`,
        'utf8',
      );
    }
  } catch {
    /* 诊断失败不影响使用 */
  }
}

function updateContext(): void {
  const isProblem = activeProblemEditor() !== undefined;
  void vscode.commands.executeCommand('setContext', 'lcJavaDebug.isProblemFile', isProblem);
  if (statusBarItem) {
    if (isProblem) {
      statusBarItem.show();
    } else {
      statusBarItem.hide();
    }
  }
}

/** 装完新版本不重载窗口，跑的还是旧代码——发现磁盘上的包比宿主进程新就提醒。 */
function warnIfStaleBuild(context: vscode.ExtensionContext): void {
  try {
    const stat = fs.statSync(context.asAbsolutePath('package.json'));
    const hostStartedAt = Date.now() - process.uptime() * 1000;
    if (stat.mtimeMs > hostStartedAt + 3000) {
      void vscode.window
        .showWarningMessage('插件已在磁盘上更新，需要重载窗口才会用上新版本。', '重载窗口')
        .then((choice) => {
          if (choice === '重载窗口') {
            void vscode.commands.executeCommand('workbench.action.reloadWindow');
          }
        });
    }
  } catch {
    /* 忽略 */
  }
}

/** 把激活时的上下文写到 .lcdebug/activation.log，排查「F5 没反应」用。 */
function logActivation(context: vscode.ExtensionContext): void {
  try {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
      return;
    }
    const editor = vscode.window.activeTextEditor;
    const dir = path.join(root, '.lcdebug');
    fs.mkdirSync(dir, { recursive: true });
    const line = [
      new Date().toISOString(),
      `v${String(context.extension.packageJSON.version)}`,
      `editor=${editor?.document.uri.fsPath ?? 'none'}`,
      `lang=${editor?.document.languageId ?? 'none'}`,
      `isProblem=${String(editor ? looksLikeProblem(editor.document.getText()) : false)}`,
    ].join(' ');
    fs.appendFileSync(path.join(dir, 'activation.log'), line + '\n', 'utf8');
  } catch {
    /* 诊断日志失败不影响使用 */
  }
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

/** LeetCode 判题机隐式导入的 java.util 类型：本地编译缺 import 时自动补。 */
const UTIL_CLASSES = new Set([
  'Set', 'HashSet', 'LinkedHashSet', 'TreeSet', 'Map', 'HashMap', 'LinkedHashMap', 'TreeMap',
  'List', 'ArrayList', 'LinkedList', 'Deque', 'ArrayDeque', 'Queue', 'PriorityQueue', 'Stack',
  'Iterator', 'ListIterator', 'Collections', 'Arrays', 'Comparator', 'Objects', 'Optional',
  'Random', 'Scanner', 'BitSet', 'Vector', 'Hashtable', 'EnumMap', 'EnumSet', 'StringJoiner',
  'AbstractMap', 'AbstractList', 'AbstractSet', 'SortedSet', 'SortedMap', 'NavigableSet', 'NavigableMap',
]);

function missingUtilSymbols(stderr: string): string[] {
  const symbols: string[] = [];
  const patterns = [/符号:\s*类\s+([A-Za-z_$][\w$]*)/g, /symbol:\s*class\s+([A-Za-z_$][\w$]*)/g];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(stderr)) !== null) {
      symbols.push(m[1]);
    }
  }
  const unique = [...new Set(symbols)];
  return unique.every((s) => UTIL_CLASSES.has(s)) ? unique : [];
}

/** 在 `// @lc code=start` 之前插入 import java.util.*;（不进入提交区）。 */
async function addUtilImport(editor: vscode.TextEditor): Promise<boolean> {
  const doc = editor.document;
  const text = doc.getText();
  if (/^\s*import\s+java\.util\.\*;/m.test(text)) {
    return false;
  }
  const lines = text.split(/\r\n|\n|\r/);
  let insertLine = lines.findIndex((l) => l.includes('@lc code=start'));
  if (insertLine < 0) {
    const pkgLine = lines.findIndex((l) => /^\s*package\s/.test(l));
    insertLine = pkgLine + 1;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.insert(doc.uri, new vscode.Position(insertLine, 0), 'import java.util.*;\n\n');
  await vscode.workspace.applyEdit(edit);
  await doc.save();
  return true;
}

/** 准备阶段：读文件 -> 解析 -> 生成 Runner -> 编译。失败时返回 undefined 并已提示用户。 */
async function prepare(
  caseIndex?: number,
  options: { forceCopy?: boolean; depth?: number; manualInput?: string } = {},
): Promise<PreparedProblem | undefined> {
  const editor = preferredEditor ?? vscode.window.activeTextEditor;
  preferredEditor = undefined;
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
  const workRoot = path.join(workspaceRootFor(filePath), cfg.workRootName);
  try {
    fs.mkdirSync(workRoot, { recursive: true });
    logFilePath = path.join(workRoot, 'lcdebug.log');
  } catch {
    logFilePath = undefined;
  }
  log('');
  log(`=== ${new Date().toLocaleString()} 准备调试 ${path.basename(filePath)} ===`);
  await ensureWorkspaceGenerateSettings();
  const configuredMode = vscode.workspace.getConfiguration('leetcodeJavaDebug').get<string>('compileMode', 'inplace');

  // 文件名非法 / 没有 package：JDT 会把多道题的 class Solution 当成同一个类，断点串台。
  // 直接静默整理成 p128/Solution.java，不再弹窗。
  const autoMigrate = vscode.workspace.getConfiguration('leetcodeJavaDebug').get<boolean>('autoMigrate', true);
  if (autoMigrate && needsMigration(filePath, raw) && (options.depth ?? 0) < 2) {
    try {
      const plan = planMigration(filePath, workspaceRootFor(filePath), raw);
      executeMigration(plan);
      log(`▶ 已自动整理：${path.basename(filePath)} → ${path.relative(workspaceRootFor(filePath), plan.to)}`);
      const doc = await vscode.workspace.openTextDocument(plan.to);
      await vscode.window.showTextDocument(doc, { preview: false });
      return prepare(caseIndex, { ...options, depth: (options.depth ?? 0) + 1 });
    } catch (error) {
      log(`▶ 自动整理失败：${String(error)}`);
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
    prepared = prepareProblem(filePath, raw, { workRoot, caseIndex, manualInput: options.manualInput });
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

  log(`▶ javac ${path.basename(prepared.compileSource)} + 生成的 Runner（${cfg.toolchain.javac}）`);
  let compiled = await compileJava(cfg.toolchain, sourcesFor(prepared), prepared.outDir);
  log(`▶ javac 退出码 ${compiled.code}`);
  if (compiled.code !== 0) {
    const symbols = missingUtilSymbols(compiled.stderr);
    if (symbols.length > 0 && (await addUtilImport(editor))) {
      log(`▶ 编译缺 java.util 导入（${symbols.join(', ')}），已自动补上 import java.util.*;`);
      if (useCopy) {
        copySourceToLegalName(prepared);
      }
      compiled = await compileJava(cfg.toolchain, sourcesFor(prepared), prepared.outDir);
    }
  }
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
  log('▶ 编译失败');
  log(stderr.trim() || '(javac 没有输出错误信息)');
  log(`生成的 Runner：${path.join(prepared.genDir, prepared.generated.runnerFileName)}`);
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

async function runProblem(options: { debug: boolean; caseIndex?: number; manualInput?: string }): Promise<void> {
  diagCommand(options.debug ? 'cmd:debug' : 'cmd:run');
  const editor = activeProblemEditor();
  if (!editor) {
    // 普通 Java 文件：把 F5 交还给 VSCode 默认的调试/运行行为
    await vscode.commands.executeCommand(options.debug ? 'workbench.action.debug.start' : 'workbench.action.debug.run');
    return;
  }
  preferredEditor = editor;
  try {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (root) {
      const dir = path.join(root, '.lcdebug');
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        path.join(dir, 'activation.log'),
        `[${new Date().toISOString()}] command=${options.debug ? 'debug' : 'run'} invoked\n`,
        'utf8',
      );
    }
  } catch {
    /* 诊断日志失败不影响使用 */
  }
  const prepared = await prepare(options.caseIndex, { manualInput: options.manualInput });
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
  const result = await runJavaClass(cfg.toolchain, prepared.outDir, prepared.mainClass, cfg.vmArgs);
  report(prepared, result.stdout, result.stderr, result.code);
}

async function runWithDebugger(prepared: PreparedProblem): Promise<void> {
  const cfg = readConfiguration();
  const info = detectDebugger(cfg.debuggerPreference);
  log(`▶ 调试器探测结果：${info ? info.label : '未找到'}`);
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

  const isolated = isolateBreakpoints(prepared.problem.fsPath);
  if (isolated > 0) {
    log(`▶ 已临时隐藏其它文件的 ${isolated} 个断点（多道题的 Solution 同名会互相干扰），会话结束后恢复`);
  }
  log(`▶ 启动调试 JVM：${cfg.toolchain.java} -cp ${prepared.outDir} ${prepared.mainClass}`);
  const vm = await startDebugJvm(cfg.toolchain, prepared.outDir, prepared.mainClass, cfg.vmArgs);
  log(`▶ JVM pid=${vm.child.pid}，JDWP 端口 ${vm.port}，等待监听…`);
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
    log('▶ JDWP 已就绪');
  } catch (error) {
    log(`▶ 启动调试 JVM 失败：${String(error)}`);
    killJvm();
    restoreBreakpoints();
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
    restoreBreakpoints();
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

  log(`▶ 已启动调试会话（${info.label}，端口 ${vm.port}）`);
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
    restoreBreakpoints();
    report(prepared, text, '', 0);
  });
}

/** 打印运行/调试结果。 */
function report(prepared: PreparedProblem, stdout: string, stderr: string, code: number): void {
  const cfg = readConfiguration();
  const parsed = parseRunnerOutput(stdout);
  log('');
  log(`▶ ${path.basename(prepared.problem.fsPath)}（${labelOfCase(prepared)}）`);
  log(`▶ 输入：${prepared.selected.inputText.replace(/\s*\n\s*/g, ' ⏎ ')}`);
  if (parsed.output !== undefined) {
    log(`▶ 输出：${parsed.output}`);
  } else {
    log('▶ 输出：(没有拿到结果)');
  }
  if (cfg.compareExpected && prepared.selected.expected) {
    const outcome = compareOutput(parsed.output, prepared.selected.expected);
    const icon = outcome === 'match' ? '✅ 通过' : outcome === 'mismatch' ? '❌ 不匹配' : '⚠️ 无法比较';
    log(`▶ 期望：${prepared.selected.expected}  ${icon}`);
  }
  if (parsed.ms !== undefined) {
    log(`▶ 用时：${parsed.ms.toFixed(3)} ms`);
  }
  if (code !== 0) {
    log(`▶ 进程退出码：${code}`);
  }
  if (stderr.trim()) {
    log('▶ 标准错误：');
    log(stderr.trim());
  }
  if (parsed.log) {
    log('▶ 程序输出：');
    log(parsed.log);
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

/** 保存自定义用例的文件（每道题一份，下次自动带出）。 */
function customCasePath(editor: vscode.TextEditor, workRootName: string): string {
  const filePath = editor.document.uri.fsPath;
  const workRoot = path.join(workspaceRootFor(filePath), workRootName);
  return path.join(workRoot, problemKey(filePath, workRoot), 'custom-case.txt');
}

/** 默认用例的输入文本，作为自定义用例的初始值。 */
function defaultCaseText(editor: vscode.TextEditor): string {
  try {
    const raw = editor.document.getText();
    const problem = parseProblemFile(editor.document.uri.fsPath, raw);
    const skeleton = parseSkeleton(problem.code);
    const params = skeleton.kind === 'function' ? skeleton.mainClass.methods[0]?.params ?? [] : [];
    const cases = parseTestCases(problem.description, params);
    return cases[0]?.inputText ?? '';
  } catch {
    return '';
  }
}

/** 自定义用例：输入框 -> 记住 -> 用它调试。 */
async function customCase(): Promise<void> {
  const editor = activeProblemEditor();
  if (!editor) {
    void vscode.window.showWarningMessage('请先打开一道 LeetCode 的 Java 题解。');
    return;
  }
  const cfg = readConfiguration();
  const storePath = customCasePath(editor, cfg.workRootName);
  let initial = '';
  try {
    initial = fs.readFileSync(storePath, 'utf8').trim();
  } catch {
    initial = '';
  }
  if (!initial) {
    const clip = (await vscode.env.clipboard.readText()).trim();
    initial = /^\[|\w\s*=/.test(clip) ? clip : defaultCaseText(editor);
  }

  const input = await vscode.window.showInputBox({
    title: '自定义测试用例',
    prompt: '例：nums = [2,7,11,15], target = 9；设计题用 \\n 分隔两行：["MyStack","push"]\\n[[],[1]]',
    value: initial,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length > 0 ? undefined : '用例不能为空'),
  });
  if (input === undefined) {
    return;
  }
  const text = input.trim();
  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    fs.writeFileSync(storePath, text, 'utf8');
  } catch {
    /* 记不住也没关系 */
  }
  preferredEditor = editor;
  await runProblem({ debug: true, manualInput: text });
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
    java: { ...javaCfg, folder: 'p${id}', filename: 'Solution.${ext}' },
  };
  // filePath 是 application 级设置，必须写用户设置
  await leetcodeCfg.update('filePath', merged, vscode.ConfigurationTarget.Global);
  return true;
}

/**
 * 让 LeetCode 插件以后直接把题目生成到 p123/Solution.java。
 * 注意 `leetcode.filePath` 是 application 级设置，只能写进用户设置，写工作区会失败。
 */
async function ensureWorkspaceGenerateSettings(): Promise<void> {
  try {
    const leetcode = vscode.workspace.getConfiguration('leetcode');
    const current = (leetcode.get<Record<string, unknown>>('filePath') ?? {}) as Record<string, unknown>;
    const javaCfg = (current.java ?? {}) as Record<string, unknown>;
    let changed = false;
    if (String(javaCfg.folder ?? '') !== 'p${id}' || String(javaCfg.filename ?? '') !== 'Solution.${ext}') {
      await leetcode.update(
        'filePath',
        { ...current, java: { ...javaCfg, folder: 'p${id}', filename: 'Solution.${ext}' } },
        vscode.ConfigurationTarget.Global,
      );
      changed = true;
    }
    if (vscode.workspace.workspaceFolders?.length && leetcode.get<boolean>('showCommentDescription', false) !== true) {
      await leetcode.update('showCommentDescription', true, vscode.ConfigurationTarget.Workspace);
      changed = true;
    }
    if (changed) {
      log('▶ 已设置 leetcode.filePath = p${id}/Solution.${ext}（以后拉题直接生成在可调试的位置）');
    }
  } catch (error) {
    log(`▶ 更新 LeetCode 插件设置失败：${String(error)}`);
  }
}

/** 手动整理：把题目搬进独立 package，例如 1.two-sum/Solution.java -> p1_two_sum/Solution.java */
async function migrateCurrent(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'java') {
    void vscode.window.showWarningMessage('请先打开一道 Java 题解文件。');
    return;
  }
  const filePath = editor.document.uri.fsPath;
  const raw = editor.document.getText();
  const dir = path.dirname(filePath);
  const siblings = findMigratableFiles(dir);

  if (!needsMigration(filePath, raw)) {
    if (siblings.length > 0) {
      const answer = await vscode.window.showInformationMessage(
        `当前题目已经整好了，但同目录还有 ${siblings.length} 个题目需要整理，要一起做吗？`,
        '整理其余',
        '不用',
      );
      if (answer === '整理其余') {
        await migrateFiles(siblings);
      }
    } else {
      void vscode.window.showInformationMessage('当前文件不需要整理。');
    }
    return;
  }

  const wsRoot = workspaceRootFor(filePath);
  const plan = planMigration(filePath, wsRoot, raw);
  const items: vscode.QuickPickItem[] = [
    {
      label: '只整理当前文件',
      description: `${path.basename(filePath)} → ${plan.packageName}/Solution.java`,
    },
  ];
  if (siblings.length > 0) {
    items.push({
      label: `整理这个目录下的全部 ${siblings.length + 1} 个`,
      description: '每个题目一个 package，之后断点不会互相干扰',
    });
  }
  const picked = await vscode.window.showQuickPick(items, { title: '整理成可调试的目录结构' });
  if (!picked) {
    return;
  }
  const targets = picked.label.startsWith('只整理') ? [filePath] : [filePath, ...siblings];
  const moved = await migrateFiles(targets);
  await configureLeetCodeFilePath(false);
  const first = moved[0] ?? plan.to;
  if (fs.existsSync(first)) {
    const doc = await vscode.workspace.openTextDocument(first);
    await vscode.window.showTextDocument(doc);
  }
  void vscode.window.showInformationMessage(
    `已整理 ${moved.length} 个文件，每个题目有了自己的 package。断点可以直接打在 Solution.java 里了。`,
  );
}

async function migrateFiles(files: string[]): Promise<string[]> {
  const moved: string[] = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const plan = planMigration(file, workspaceRootFor(file), raw);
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

  const debugCfg = vscode.workspace.getConfiguration('debug');
  if (debugCfg.get<boolean>('autoExpandLazyVariables') !== true) {
    const target = vscode.workspace.workspaceFolders?.length
      ? vscode.ConfigurationTarget.Workspace
      : vscode.ConfigurationTarget.Global;
    await debugCfg.update('autoExpandLazyVariables', true, target);
    steps.push('已开启 debug.autoExpandLazyVariables（变量面板会自动展开 ListNode/TreeNode 的内容）。');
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
