// 用工作区里的真实题解批量验证「解析 -> 生成 -> 编译 -> 运行 -> 比对」。
// 只在临时目录里操作副本，不碰原始文件。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ensureFileHeader } = require('../out/src/naming');
const { parseMeta } = require('../out/src/problemFile');
const { prepareProblem, writeGenerated, sourcesFor } = require('../out/src/pipeline');
const { resolveToolchain, compileJava, runJavaClass } = require('../out/src/java');
const { parseRunnerOutput, compareOutput } = require('../out/src/result');

const root = process.argv[2] || process.cwd();
const toolchain = resolveToolchain();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-sweep-'));

function javaFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) javaFiles(full, out);
    else if (entry.name.endsWith('.java')) out.push(full);
  }
  return out;
}

(async () => {
  const files = javaFiles(root).filter((f) => fs.readFileSync(f, 'utf8').includes('@lc app='));
  const results = [];
  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    const meta = parseMeta(raw);
    const pkg = `p${meta.id || 'x'}`;
    const dir = path.join(work, pkg);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'Solution.java');
    fs.writeFileSync(target, raw, 'utf8');
    ensureFileHeader(target, pkg);
    const rel = path.relative(root, file);
    const row = { file: rel, id: meta.id, status: '', detail: '' };
    try {
      const prepared = prepareProblem(target, fs.readFileSync(target, 'utf8'), {
        workRoot: path.join(work, 'run', pkg),
      });
      row.method = prepared.skeleton.kind === 'function'
        ? `${prepared.skeleton.mainClass.methods[0].ret} ${prepared.skeleton.mainClass.methods[0].name}(...)`
        : `design ${prepared.skeleton.className}`;
      row.cases = prepared.cases.length;
      writeGenerated(prepared);
      const compiled = await compileJava(toolchain, sourcesFor(prepared), prepared.outDir);
      if (compiled.code !== 0) {
        row.status = 'COMPILE_FAIL';
        row.detail = compiled.stderr.split('\n').filter((l) => l.includes('错误') || l.includes('error')).slice(0, 2).join(' | ');
        results.push(row);
        continue;
      }
      const run = await runJavaClass(toolchain, prepared.outDir, prepared.mainClass);
      const parsed = parseRunnerOutput(run.stdout);
      if (run.code !== 0) {
        row.status = 'RUNTIME_FAIL';
        row.detail = run.stderr.split('\n')[0] || parsed.log.split('\n').pop();
      } else if (parsed.output === undefined) {
        row.status = 'NO_OUTPUT';
        row.detail = parsed.log.slice(0, 120);
      } else {
        const cmp = compareOutput(parsed.output, prepared.selected.expected);
        row.status = cmp === 'match' ? 'OK' : cmp === 'mismatch' ? 'WRONG_ANSWER' : 'OK(no-expect)';
        row.detail = `输出 ${parsed.output}${prepared.selected.expected ? ` / 期望 ${prepared.selected.expected}` : ''}`;
      }
    } catch (error) {
      row.status = 'PREPARE_FAIL';
      row.detail = String(error.message || error).slice(0, 160);
    }
    results.push(row);
  }

  for (const r of results) {
    console.log(`${r.status.padEnd(14)} ${String(r.file).padEnd(34)} ${r.method || ''} cases=${r.cases ?? '-'}`);
    if (r.detail) console.log(`${''.padEnd(15)}${r.detail}`);
  }
  const ok = results.filter((r) => r.status.startsWith('OK')).length;
  console.log(`\n== ${ok}/${results.length} 通过 ==`);
  fs.rmSync(work, { recursive: true, force: true });
})();
