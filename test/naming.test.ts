import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ensureFileHeader, isLegalJavaBaseName, needsMigration, planMigration, slugToPackage } from '../src/naming';

test('Java 文件名合法性判断', () => {
  assert.equal(isLegalJavaBaseName('Solution'), true);
  assert.equal(isLegalJavaBaseName('_Sol$1'), true);
  assert.equal(isLegalJavaBaseName('1.two-sum'), false);
  assert.equal(isLegalJavaBaseName('两数之和'), false);
});

test('目录名转 package 名', () => {
  assert.equal(slugToPackage('1.two-sum'), 'p1_two_sum');
  assert.equal(slugToPackage('206.reverse-linked-list'), 'p206_reverse_linked_list');
  assert.equal(slugToPackage('Solution'), 'solution');
});

test('整理计划：用 @lc 题号生成 p128 这种稳定包名', () => {
  const raw = '/*\n * @lc app=leetcode.cn id=128 lang=java\n */\n// @lc code=start\nclass Solution {}\n// @lc code=end\n';
  const plan = planMigration('/tmp/ws/128.最长连续序列.java', '/tmp/ws', raw);
  assert.equal(plan.packageName, 'p128');
  assert.equal(plan.folder, '/tmp/ws/p128');
  assert.equal(plan.to, '/tmp/ws/p128/Solution.java');
  assert.equal(plan.needsPackageLine, true);
});

test('ensureFileHeader：补 package 与 import，且可重复调用', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-header-'));
  const file = path.join(dir, 'Solution.java');
  const body = '/*\n * @lc app=leetcode.cn id=128 lang=java\n */\n// @lc code=start\nclass Solution {}\n// @lc code=end\n';
  fs.writeFileSync(file, body, 'utf8');
  ensureFileHeader(file, 'p128');
  const once = fs.readFileSync(file, 'utf8');
  assert.match(once, /^package p128;/);
  assert.match(once, /^import java\.util\.\*;$/m);
  ensureFileHeader(file, 'p128');
  assert.equal(fs.readFileSync(file, 'utf8'), once, '重复调用不应重复插入');
  // import 必须在 code=start 之前，否则会被提交到 LeetCode
  assert.ok(once.indexOf('import java.util.*;') < once.indexOf('@lc code=start'));
});

test('needsMigration：没有 package 或文件名非法都要整理', () => {
  assert.equal(needsMigration('/tmp/ws/1.two-sum/Solution.java', 'class Solution {}'), true);
  assert.equal(needsMigration('/tmp/ws/p1_two_sum/Solution.java', 'package p1_two_sum;\nclass Solution {}'), false);
});
