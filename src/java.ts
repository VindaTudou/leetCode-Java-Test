import { spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';

export interface Toolchain {
  java: string;
  javac: string;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** 依次尝试：显式配置 -> JAVA_HOME -> PATH。 */
export function resolveToolchain(javaPath?: string, javacPath?: string): Toolchain {
  const home = process.env.JAVA_HOME;
  const fromHome = (exe: string): string | undefined => {
    if (!home) {
      return undefined;
    }
    const candidate = path.join(home, 'bin', exe);
    return fs.existsSync(candidate) ? candidate : undefined;
  };
  const java = javaPath?.trim() || fromHome(process.platform === 'win32' ? 'java.exe' : 'java') || 'java';
  const javac = javacPath?.trim() || fromHome(process.platform === 'win32' ? 'javac.exe' : 'javac') || 'javac';
  return { java, javac };
}

/** 检查工具链是否可用，返回版本信息或错误。 */
export function checkToolchain(tc: Toolchain): { ok: boolean; javaVersion?: string; error?: string } {
  const res = spawnSync(tc.java, ['-version'], { encoding: 'utf8' });
  if (res.error) {
    return { ok: false, error: `找不到 java 可执行文件：${tc.java}（可设置 leetcodeJavaDebug.javaPath）` };
  }
  const version = `${res.stderr || ''}${res.stdout || ''}`.split('\n')[0]?.trim();
  const javacRes = spawnSync(tc.javac, ['-version'], { encoding: 'utf8' });
  if (javacRes.error) {
    return { ok: false, error: `找不到 javac 可执行文件：${tc.javac}（JDK 才能编译，JRE 不行）` };
  }
  return { ok: true, javaVersion: version };
}

export function compileJava(tc: Toolchain, files: string[], outDir: string): Promise<ExecResult> {
  fs.mkdirSync(outDir, { recursive: true });
  const args = ['-g', '-encoding', 'UTF-8', '-d', outDir, '-proc:none', ...files];
  return execFile(tc.javac, args);
}

export function runJavaClass(
  tc: Toolchain,
  outDir: string,
  mainClass: string,
  vmArgs: string[] = [],
): Promise<ExecResult> {
  const args = ['-Dfile.encoding=UTF-8', '-cp', outDir, ...vmArgs, mainClass];
  return execFile(tc.java, args);
}

export interface DebugJvm {
  child: import('child_process').ChildProcess;
  port: number;
  /** 等 JDWP 端口可连接 */
  ready: Promise<void>;
  /** JVM 的标准输出（调试结束后可以用来展示结果） */
  output: () => string;
}

/** 启动一个 suspend=y 的 JVM，等待调试器 attach。 */
export async function startDebugJvm(
  tc: Toolchain,
  outDir: string,
  mainClass: string,
  vmArgs: string[] = [],
): Promise<DebugJvm> {
  const port = await findFreePort();
  let buffer = '';
  const child = spawn(
    tc.java,
    [
      '-Dfile.encoding=UTF-8',
      `-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`,
      '-cp',
      outDir,
      ...vmArgs,
      mainClass,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  child.stdout?.on('data', (d) => {
    buffer += String(d);
  });
  child.stderr?.on('data', (d) => {
    buffer += String(d);
  });
  // 不能用 TCP 连一下来判断就绪：JDWP 只接受一个连接，探测本身会把调试器的连接吃掉
  // （JVM 会打印 "handshake failed - connection prematurally closed"）。
  // 正解是等 JVM 自己打印监听地址那一行。
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('JVM 15 秒内没有进入调试监听状态')), 15000);
    const check = (): void => {
      if (/Listening for transport dt_socket at address:\s*\d+/.test(buffer)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', check);
    child.stderr?.on('data', check);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`无法启动 java（${tc.java}）：${String(error)}`));
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`JVM 启动失败（退出码 ${code}）：\n${buffer}`));
    });
    check();
  });
  return { child, port, ready, output: () => buffer };
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address === 'string' || address === null) {
        server.close();
        reject(new Error('无法分配端口'));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

export function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = (): void => {
      const socket = net.connect(port, '127.0.0.1');
      socket.setTimeout(500);
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      const retry = (): void => {
        socket.destroy();
        if (Date.now() > deadline) {
          reject(new Error(`等待 JVM 调试端口 ${port} 超时`));
          return;
        }
        setTimeout(attempt, 120);
      };
      socket.once('error', retry);
      socket.once('timeout', retry);
    };
    attempt();
  });
}

function execFile(cmd: string, args: string[], timeoutMs = 60000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve({ code: -1, stdout: '', stderr: `命令超时（${timeoutMs}ms）：${cmd}` });
    }, timeoutMs);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr?.on('data', (d) => {
      stderr += String(d);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${String(error)}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
