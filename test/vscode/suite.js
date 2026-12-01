// 在真实 VSCode 扩展宿主里跑：开文件 -> 下断点 -> 启动调试 -> 读调用栈。
const vscode = require('vscode');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, timeoutMs, fn) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = String(error);
    }
    await sleep(500);
  }
  throw new Error(`${label} 超时（${timeoutMs}ms），最后一次：${last}`);
}

async function breakOn(session) {
  try {
    const threads = await session.customRequest('threads');
    for (const thread of (threads && threads.threads) || []) {
      const frames = await session.customRequest('stackTrace', { threadId: thread.id, levels: 5 });
      if (frames && frames.stackFrames && frames.stackFrames.length > 0) {
        return frames.stackFrames;
      }
    }
  } catch (error) {
    /* 还在跑，正常 */
  }
  return undefined;
}

exports.run = async function run() {
  const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
  if (!folder) throw new Error('没有打开工作区');
  console.log('[test] workspace =', folder.uri.fsPath);

  const cases = [
    { rel: 'p3/Solution.java', anchor: 'int best = 0;' },
    { rel: 'p104/Solution.java', anchor: 'return 0;' },
    { rel: 'p155/Solution.java', anchor: 'int min = stack.isEmpty()' },
  ];

  // 等 Java 语言服务器把新工作区导入完，否则第一次 attach 可能失败
  console.log('[test] 等待 Java 语言服务器就绪…');
  await sleep(60000);

  let failures = 0;
  for (const item of cases) {
    const filePath = path.join(folder.uri.fsPath, item.rel);
    const doc = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(doc, { preview: false });
    const lines = doc.getText().split(/\r\n|\n|\r/);
    const line = lines.findIndex((l) => l.includes(item.anchor));
    if (line < 0) throw new Error(`找不到锚点行：${item.anchor}`);

    const breakpoint = new vscode.SourceBreakpoint(new vscode.Location(doc.uri, new vscode.Position(line, 0)));
    vscode.debug.addBreakpoints([breakpoint]);
    console.log(`[test] ${item.rel} 断点在第 ${line + 1} 行`);

    const started = Date.now();
    await vscode.commands.executeCommand('lcJavaDebug.debug');
    const session = await waitFor('调试会话', 120000, () => vscode.debug.activeDebugSession);
    console.log(`[test] 会话已建立（${Date.now() - started}ms），等待断点命中…`);

    // 刚 attach 时 VM 可能还停在启动点（__LcRunner 第一行），要等到断点那一帧
    const norm = (p) => String(p || '').replace(/^\/private/, '');
    const frames = await waitFor('断点命中', 90000, async () => {
      const stack = await breakOn(session);
      if (!stack) return false;
      const top = stack[0];
      const sameFile = norm(top.source && top.source.path) === norm(filePath);
      const sameLine = top.line === line + 1;
      return sameFile && sameLine ? stack : false;
    });
    const top = frames[0];
    console.log(`[test] 停在 ${top.source && top.source.path}:${top.line}  PASS`);

    await vscode.debug.stopDebugging(session);
    await sleep(800);
    vscode.debug.removeBreakpoints([breakpoint]);
    await sleep(500);
  }

  if (failures > 0) {
    throw new Error(`${failures} 个用例失败`);
  }
  console.log('[test] 全部通过');
};
