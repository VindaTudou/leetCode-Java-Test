import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { compileJava, resolveToolchain, findFreePort } from '../src/java';
import { prepareProblem, sourcesFor, writeGenerated } from '../src/pipeline';

const fixtureDir = path.join(__dirname, '..', '..', 'test', 'fixtures');
const hasJdb = spawnSync('jdb', ['-version'], { encoding: 'utf8' }).error === undefined;

/**
 * 端到端验证：编译 -> 起一个 suspend=y 的 JVM -> 用 jdb attach -> 在 Solution 里下断点并命中。
 * 这一步证明「就地编译原文件 + SourceFile 是原文件名 + JDWP 断点」这条链路成立。
 */
test('jdb attach 后能在 Solution 里命中行断点', { skip: !hasJdb && '没有 jdb（需要 JDK）' }, async () => {
  const tc = resolveToolchain();
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lcdebug-jdb-'));
  const fsPath = path.join(fixtureDir, '1.two-sum.java');
  const raw = fs.readFileSync(fsPath, 'utf8');
  const prepared = prepareProblem(fsPath, raw, { workRoot });
  writeGenerated(prepared);
  const compiled = await compileJava(tc, sourcesFor(prepared), prepared.outDir);
  assert.equal(compiled.code, 0, compiled.stderr);

  const lines = raw.split(/\r?\n/);
  const signature = lines.findIndex((l) => l.includes('public int[] twoSum'));
  assert.ok(signature >= 0, '没找到方法声明行');
  // 断点要打在方法体第一行可执行语句上（签名行本身没有字节码）
  let bodyLine = signature + 1;
  while (bodyLine < lines.length) {
    const t = lines[bodyLine].trim();
    if (t !== '' && t !== '{' && !t.startsWith('//')) {
      break;
    }
    bodyLine++;
  }
  const line = bodyLine + 1;

  const port = await findFreePort();
  const jvm = spawn(
    tc.java,
    [
      `-agentlib:jdwp=transport=dt_socket,server=y,suspend=y,address=127.0.0.1:${port}`,
      '-cp',
      prepared.outDir,
      '__LcRunner',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let jvmOut = '';
  jvm.stdout.on('data', (d) => (jvmOut += String(d)));
  jvm.stderr.on('data', (d) => (jvmOut += String(d)));

  try {
    // 等 JVM 自己打印监听行（不要去 connect 探测，JDWP 只接受一个连接）
    await waitForListening(() => jvmOut, 15000);

    const debuggerOutput = await runJdb(port, `stop at Solution:${line}`, 15000);
    assert.match(debuggerOutput, /(Breakpoint hit|断点命中)/i, `jdb 没有命中断点：\n${debuggerOutput}`);
    assert.match(debuggerOutput, /Solution\.twoSum/, '断点没有停在 Solution.twoSum');
    // 栈帧里应当显示原始文件名，这是断点能绑回 1.two-sum.java 的依据
    assert.match(debuggerOutput, /1\.two-sum\.java/, `栈帧里没有出现原始文件名：\n${debuggerOutput}`);
  } finally {
    jvm.kill('SIGKILL');
  }
});

function waitForListening(read: () => string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const tick = (): void => {
      if (/Listening for transport dt_socket at address:\s*\d+/.test(read())) {
        resolve();
        return;
      }
      if (Date.now() > deadline) {
        reject(new Error(`JVM 没有进入调试监听状态：\n${read()}`));
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

/** 跑一次 jdb：设断点 -> cont -> 等到命中/退出。autoContinue=false 时保持挂起便于断言。 */
function runJdb(port: number, stopCommand: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn('jdb', ['-attach', `127.0.0.1:${port}`], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let done = false;
    const finish = (): void => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      resolve(out);
    };
    const timer = setTimeout(finish, timeoutMs);
    child.stdout.on('data', (d) => {
      out += String(d);
      if (/(Breakpoint hit|断点命中)/i.test(out) && !out.includes('__WHERE__')) {
        out += '__WHERE__';
        child.stdin.write('where\n');
        setTimeout(finish, 600);
      }
    });
    child.stderr.on('data', (d) => (out += String(d)));
    child.on('exit', finish);
    // 稍等 jdb 初始化，再依次发命令
    setTimeout(() => child.stdin.write(`${stopCommand}\n`), 500);
    setTimeout(() => child.stdin.write('cont\n'), 1000);
  });
}
