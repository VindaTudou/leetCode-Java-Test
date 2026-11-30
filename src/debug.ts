import * as vscode from 'vscode';

export type DebuggerType = 'java' | 'jdk';

export interface DebuggerInfo {
  type: DebuggerType;
  /** 提供给用户看的名字 */
  label: string;
  extensionId: string;
}

const KNOWN: DebuggerInfo[] = [
  { type: 'java', label: 'Red Hat Java 调试器（vscode-java-debug）', extensionId: 'vscjava.vscode-java-debug' },
  { type: 'jdk', label: 'Oracle Java+ 调试器', extensionId: 'oracle.oracle-java' },
];

/** 读取已安装扩展的 contributes.debuggers，判断是否可用。 */
function contributesDebugger(extensionId: string, type: string): boolean {
  const ids = [extensionId, extensionId === 'vscjava.vscode-java-debug' ? 'redhat.java' : ''];
  return ids.filter(Boolean).some((id) => contributesDebuggerIn(id, type));
}

function contributesDebuggerIn(extensionId: string, type: string): boolean {
  const ext = vscode.extensions.getExtension(extensionId);
  const debuggers = ext?.packageJSON?.contributes?.debuggers as Array<{ type?: string }> | undefined;
  return Array.isArray(debuggers) && debuggers.some((d) => d.type === type);
}

/** 按偏好选择一个可用的 Java 调试器；都没装则返回 undefined。 */
export function detectDebugger(preference: string): DebuggerInfo | undefined {
  const usable = KNOWN.filter((d) => contributesDebugger(d.extensionId, d.type));
  if (preference === 'java' || preference === 'jdk') {
    return usable.find((d) => d.type === preference) ?? usable[0];
  }
  return usable[0];
}

export function describeMissingDebugger(): string {
  return '没有找到可用的 Java 调试器。请安装 “Extension Pack for Java”（redhat.java）或 “Java Platform Extension for Visual Studio Code”（oracle.oracle-java）后重试。';
}

export interface AttachOptions {
  type: DebuggerType;
  port: number;
  /** 源码根目录（题目文件所在目录），用于把断点绑定回原文件 */
  sourceDirs: string[];
  filePath: string;
  name: string;
}

export function buildAttachConfiguration(options: AttachOptions): vscode.DebugConfiguration {
  const base = {
    type: options.type,
    name: options.name,
    request: 'attach',
    hostName: '127.0.0.1',
  };
  if (options.type === 'java') {
    return {
      ...base,
      port: options.port,
      // 首次 attach 时 Java 语言服务器可能还在启动，给足重连时间
      timeout: 60000,
      // 关键：让调试器按 SourceFile 属性（= 原文件名）到这些目录里找源码
      sourcePaths: options.sourceDirs,
    };
  }
  return {
    ...base,
    port: String(options.port),
  };
}

export interface AttachResult {
  ok: boolean;
  session?: vscode.DebugSession;
  error?: string;
}

/**
 * 让 VSCode 的 Java 调试器 attach 到已经在监听端口的 JVM。
 * 成功后返回 session（调用方负责在会话结束时杀掉 JVM）。
 */
export async function attachDebugger(
  folder: vscode.WorkspaceFolder | undefined,
  config: vscode.DebugConfiguration,
  timeoutMs = 20000,
): Promise<AttachResult> {
  let started = false;
  try {
    started = await vscode.debug.startDebugging(folder, config);
  } catch (error) {
    return { ok: false, error: String(error) };
  }
  if (!started) {
    return { ok: false, error: '调试会话未能启动（调试器拒绝了这个配置）。' };
  }
  const session = await waitForSession(config.type, String(config.port), timeoutMs);
  if (!session) {
    return { ok: false, error: '调试器已启动，但没能 attach 到本地 JVM，请检查调试器输出面板。' };
  }
  return { ok: true, session };
}

function waitForSession(type: string, port: string, timeoutMs: number): Promise<vscode.DebugSession | undefined> {
  const match = (s: vscode.DebugSession): boolean =>
    s.configuration.type === type && String(s.configuration.port) === port;
  const existing = vscode.debug.activeDebugSession;
  if (existing && match(existing)) {
    return Promise.resolve(existing);
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      disposable.dispose();
      resolve(undefined);
    }, timeoutMs);
    const disposable = vscode.debug.onDidStartDebugSession((s) => {
      if (match(s)) {
        clearTimeout(timer);
        disposable.dispose();
        resolve(s);
      }
    });
  });
}

/** 会话结束（用户停止调试）时执行的清理。返回的 Disposable 需要保存。 */
export function onSessionEnd(type: string, port: number, callback: () => void): vscode.Disposable {
  return vscode.debug.onDidTerminateDebugSession((s) => {
    if (s.configuration.type === type && String(s.configuration.port) === String(port)) {
      callback();
    }
  });
}
