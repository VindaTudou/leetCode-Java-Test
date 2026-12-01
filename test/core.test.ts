import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { test } from 'node:test';
import { prepareProblem, sourcesFor, writeGenerated } from '../src/pipeline';
import { compileJava, resolveToolchain, runJavaClass } from '../src/java';
import { compareOutput, parseRunnerOutput } from '../src/result';
import { parseManualInput } from '../src/examples';

const fixtureDir = path.join(__dirname, '..', '..', 'test', 'fixtures');

function readFixture(name: string): string {
  return fs.readFileSync(path.join(fixtureDir, name), 'utf8');
}

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lcdebug-test-'));
}

test('1.两数之和：解析签名与用例', () => {
  const raw = readFixture('1.two-sum.java');
  const prepared = prepareProblem(path.join(fixtureDir, '1.two-sum.java'), raw, { workRoot: tempRoot() });
  assert.equal(prepared.problem.meta.id, '1');
  assert.equal(prepared.problem.meta.lang, 'java');
  assert.equal(prepared.skeleton.className, 'Solution');
  assert.equal(prepared.skeleton.kind, 'function');
  assert.equal(prepared.skeleton.mainClass.methods.length, 1);
  const m = prepared.skeleton.mainClass.methods[0];
  assert.equal(m.name, 'twoSum');
  assert.equal(m.ret, 'int[]');
  assert.deepEqual(
    m.params.map((p) => [p.name, p.type]),
    [
      ['nums', 'int[]'],
      ['target', 'int'],
    ],
  );
  assert.equal(prepared.cases.length, 2);
  assert.deepEqual(prepared.cases[0].args, [[2, 7, 11, 15], 9]);
  assert.equal(prepared.cases[0].expected, '[0,1]');
  assert.deepEqual(prepared.cases[1].args, [[3, 2, 4], 6]);
});

test('206.反转链表：注释里的 ListNode 定义不算，自动补 Support', () => {
  const raw = readFixture('206.reverse-linked-list.java');
  const prepared = prepareProblem(path.join(fixtureDir, '206.reverse-linked-list.java'), raw, { workRoot: tempRoot() });
  assert.equal(prepared.skeleton.className, 'Solution');
  assert.equal(prepared.skeleton.definesListNode, false);
  assert.equal(prepared.skeleton.mainClass.methods[0].ret, 'ListNode');
  assert.equal(prepared.generated.needsList, true);
  assert.ok(prepared.generated.supportFiles.some((f) => f.fileName === 'ListNode.java'));
  assert.deepEqual(prepared.cases[0].args, [[1, 2, 3, 4, 5]]);
  assert.equal(prepared.cases[0].expected, '[5,4,3,2,1]');
});

test('225.设计题：识别操作序列', () => {
  const raw = readFixture('225.implement-stack-using-queues.java');
  const prepared = prepareProblem(path.join(fixtureDir, '225.implement-stack-using-queues.java'), raw, {
    workRoot: tempRoot(),
  });
  assert.equal(prepared.skeleton.className, 'MyStack');
  assert.equal(prepared.skeleton.kind, 'design');
  assert.equal(prepared.skeleton.mainClass.methods.length, 4);
  assert.equal(prepared.skeleton.mainClass.ctors.length, 1);
  assert.ok(Array.isArray(prepared.selected.args[0]));
  assert.deepEqual((prepared.selected.args[0] as unknown[]).slice(0, 3), ['MyStack', 'push', 'push']);
});

test('54.螺旋矩阵：二维数组参数', () => {
  const raw = readFixture('54.spiral-matrix.java');
  const prepared = prepareProblem(path.join(fixtureDir, '54.spiral-matrix.java'), raw, { workRoot: tempRoot() });
  assert.equal(prepared.skeleton.mainClass.methods[0].params[0].type, 'int[][]');
  assert.deepEqual(prepared.cases[0].args, [
    [
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ],
  ]);
});

test('二叉树：自动补 TreeNode 并翻转', () => {
  const raw = readFixture('226.invert-binary-tree.java');
  const prepared = prepareProblem(path.join(fixtureDir, '226.invert-binary-tree.java'), raw, { workRoot: tempRoot() });
  assert.equal(prepared.skeleton.mainClass.methods[0].params[0].type, 'TreeNode');
  assert.equal(prepared.generated.needsTree, true);
  const treeSupport = prepared.generated.supportFiles.find((f) => f.fileName === 'TreeNode.java');
  assert.ok(treeSupport, '应当生成 TreeNode.java');
  assert.match(treeSupport.content, /toString\(\)/, 'TreeNode 需要 toString 便于调试');
  assert.deepEqual(prepared.cases[0].args, [[4, 2, 7, 1, 3, 6, 9]]);
});

test('带 package 的题解：Runner 放进同一个包并能跑通', async () => {
  const tc = resolveToolchain();
  const fsPath = path.join(fixtureDir, 'pkg', 'Solution.java');
  const prepared = prepareProblem(fsPath, fs.readFileSync(fsPath, 'utf8'), { workRoot: tempRoot() });
  assert.equal(prepared.problem.packageName, 'p1_two_sum');
  assert.equal(prepared.mainClass, 'p1_two_sum.__LcRunner');
  assert.match(prepared.generated.runnerSource, /package p1_two_sum;/);
  assert.match(prepared.generated.helper.content, /package p1_two_sum;/);
  assert.ok(prepared.genDir.endsWith(path.join('gen', 'p1_two_sum')));
  writeGenerated(prepared);
  const compiled = await compileJava(tc, sourcesFor(prepared), prepared.outDir);
  assert.equal(compiled.code, 0, compiled.stderr);
  const run = await runJavaClass(tc, prepared.outDir, prepared.mainClass);
  const result = parseRunnerOutput(run.stdout);
  assert.equal(compareOutput(result.output, '[0,1]'), 'match', `实际输出 ${result.output}`);
});

test('自定义用例：带参数名 / 带「输入：」前缀', () => {
  const params = [
    { name: 'nums', type: 'int[]' },
    { name: 'target', type: 'int' },
  ];
  assert.deepEqual(parseManualInput('nums = [2,7,11,15], target = 9', params), [[2, 7, 11, 15], 9]);
  assert.deepEqual(parseManualInput('输入：nums = [3,2,4], target = 6', params), [[3, 2, 4], 6]);
});

test('自定义用例：设计题用字面量 \\n 分两行', () => {
  const args = parseManualInput('["MyStack","push","push","top","pop","empty"]\\n[[],[1],[2],[],[],[]]', []);
  assert.equal(args.length, 2);
  assert.deepEqual((args[0] as unknown[]).slice(0, 2), ['MyStack', 'push']);
  assert.deepEqual(args[1], [[], [1], [2], [], [], []]);
});

test('自定义用例：走 prepareProblem 的 manualInput 通道并跑出结果', async () => {
  const tc = resolveToolchain();
  const fsPath = path.join(fixtureDir, 'pkg', 'Solution.java');
  const prepared = prepareProblem(fsPath, fs.readFileSync(fsPath, 'utf8'), {
    workRoot: tempRoot(),
    manualInput: 'nums = [3,2,4], target = 6',
  });
  assert.equal(prepared.selected.source, 'manual');
  writeGenerated(prepared);
  const compiled = await compileJava(tc, sourcesFor(prepared), prepared.outDir);
  assert.equal(compiled.code, 0, compiled.stderr);
  const run = await runJavaClass(tc, prepared.outDir, prepared.mainClass);
  assert.equal(compareOutput(parseRunnerOutput(run.stdout).output, '[1,2]'), 'match');
});

test('compareOutput：数值与格式容错', () => {
  assert.equal(compareOutput('[0,1]', '[0, 1]'), 'match');
  assert.equal(compareOutput('1.0', '1.00000'), 'match');
  assert.equal(compareOutput('[1,2]', '[1,3]'), 'mismatch');
  assert.equal(compareOutput('true', 'false'), 'mismatch');
  assert.equal(compareOutput(undefined, '[1]'), 'unknown');
});

const e2eCases: Array<{ fixture: string; expected: string }> = [
  { fixture: '1.two-sum.java', expected: '[0,1]' },
  { fixture: '206.reverse-linked-list.java', expected: '[5,4,3,2,1]' },
  { fixture: '225.implement-stack-using-queues.java', expected: '[null,null,null,2,2,false]' },
  { fixture: '54.spiral-matrix.java', expected: '[1,2,3,6,9,8,7,4,5]' },
  { fixture: '226.invert-binary-tree.java', expected: '[4,7,2,9,6,3,1]' },
];

for (const item of e2eCases) {
  test(`编译并运行 ${item.fixture}`, async () => {
    const tc = resolveToolchain();
    const raw = readFixture(item.fixture);
    const prepared = prepareProblem(path.join(fixtureDir, item.fixture), raw, { workRoot: tempRoot() });
    writeGenerated(prepared);
    const files = sourcesFor(prepared);
    const compiled = await compileJava(tc, files, prepared.outDir);
    assert.equal(compiled.code, 0, `javac 失败：\n${compiled.stderr}\n${prepared.generated.runnerSource}`);
    const run = await runJavaClass(tc, prepared.outDir, '__LcRunner');
    assert.equal(run.code, 0, `java 失败：\n${run.stderr}`);
    const result = parseRunnerOutput(run.stdout);
    assert.equal(compareOutput(result.output, item.expected), 'match', `实际输出 ${result.output}，期望 ${item.expected}`);
  });
}
