import assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { isLegalJavaBaseName, planMigration } from '../src/naming';

test('Java 文件名合法性判断', () => {
  assert.equal(isLegalJavaBaseName('Solution'), true);
  assert.equal(isLegalJavaBaseName('_Sol$1'), true);
  assert.equal(isLegalJavaBaseName('1.two-sum'), false);
  assert.equal(isLegalJavaBaseName('两数之和'), false);
});

test('整理计划：1.two-sum.java -> 1.two-sum/Solution.java', () => {
  const plan = planMigration('/tmp/ws/1.two-sum.java');
  assert.equal(plan.folder, path.join('/tmp/ws', '1.two-sum'));
  assert.equal(plan.to, path.join('/tmp/ws', '1.two-sum', 'Solution.java'));
});
