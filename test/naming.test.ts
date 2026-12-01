import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLegalJavaBaseName, needsMigration, planMigration, slugToPackage } from '../src/naming';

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

test('整理计划：搬进独立 package', () => {
  const plan = planMigration('/tmp/ws/1.two-sum/Solution.java', '/tmp/ws', 'class Solution {}');
  assert.equal(plan.packageName, 'p1_two_sum');
  assert.equal(plan.folder, '/tmp/ws/p1_two_sum');
  assert.equal(plan.to, '/tmp/ws/p1_two_sum/Solution.java');
  assert.equal(plan.needsPackageLine, true);
});

test('needsMigration：没有 package 或文件名非法都要整理', () => {
  assert.equal(needsMigration('/tmp/ws/1.two-sum/Solution.java', 'class Solution {}'), true);
  assert.equal(needsMigration('/tmp/ws/p1_two_sum/Solution.java', 'package p1_two_sum;\nclass Solution {}'), false);
});
