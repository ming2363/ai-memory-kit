'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MAX_BLOCK_BYTES,
  buildBlock,
  parseBlock,
  isBlockModified,
  upsertBlock,
  removeBlock,
} = require('../cli/lib/block');

test('首次插入、重复执行结果不变、规则变化后更新且区块外内容保持不变', () => {
  const original = '# 用户原有前置内容\n\n保留段落 A。\n';
  const built1 = buildBlock({
    memoryRoot: '/Users/demo/my-ai-memory',
    sharedRules: '### 语言\n默认中文。',
    toolRules: '### Claude\n遵守本地规范。',
  });

  assert.equal(built1.exceedsLimit, false);
  assert.match(built1.block, /^<!-- ai-memory-kit:begin hash=[0-9a-f]{64} -->\n/);
  assert.match(built1.block, /\n<!-- ai-memory-kit:end -->$/);
  assert.ok(built1.block.includes('记忆库：/Users/demo/my-ai-memory'));

  // 1. 首次插入
  const first = upsertBlock(original, built1.block);
  assert.equal(first.changed, true);
  assert.equal(first.action, 'inserted');
  assert.ok(first.content.startsWith(original));
  assert.equal(isBlockModified(first.content), false);

  // 2. 重复执行结果完全不变
  const second = upsertBlock(first.content, built1.block);
  assert.equal(second.changed, false);
  assert.equal(second.action, 'unchanged');
  assert.equal(second.content, first.content);

  // 3. 规则变化后更新区块，区块外内容只字未改
  const built2 = buildBlock({
    memoryRoot: '/Users/demo/my-ai-memory',
    sharedRules: '### 语言\n默认中文（更新版）。',
    toolRules: '### Claude\n遵守本地规范。',
  });
  const third = upsertBlock(second.content, built2.block);
  assert.equal(third.changed, true);
  assert.equal(third.action, 'updated');
  assert.ok(third.content.startsWith('# 用户原有前置内容\n\n保留段落 A。\n\n'));
  assert.ok(third.content.includes('默认中文（更新版）。'));
  assert.equal(isBlockModified(third.content), false);

  // 4. 移除区块后精确还原为安装前内容
  const removed = removeBlock(third.content);
  assert.equal(removed.removed, true);
  assert.equal(removed.content, original);
});

test('区块内容被手动修改导致 hash 不一致时拒绝覆盖，传入 force 时允许覆盖', () => {
  const built = buildBlock({
    memoryRoot: '/Users/demo/my-ai-memory',
    sharedRules: '规则一',
    toolRules: '',
  });
  const inserted = upsertBlock('# 头部\n', built.block);

  // 模拟人工改动区块内文字
  const tampered = inserted.content.replace('规则一', '被手动篡改的规则');
  assert.equal(isBlockModified(tampered), true);

  const parsed = parseBlock(tampered);
  assert.equal(parsed.found, true);
  assert.notEqual(parsed.headerHash, parsed.actualHash);

  const nextBuilt = buildBlock({
    memoryRoot: '/Users/demo/my-ai-memory',
    sharedRules: '规则二',
    toolRules: '',
  });

  assert.throws(
    () => upsertBlock(tampered, nextBuilt.block, { force: false }),
    (err) => err.code === 'BLOCK_MODIFIED' && /入口区块已被手动修改/.test(err.message)
  );

  const forced = upsertBlock(tampered, nextBuilt.block, { force: true });
  assert.equal(forced.changed, true);
  assert.equal(isBlockModified(forced.content), false);
  assert.ok(forced.content.includes('规则二'));
  assert.ok(forced.content.startsWith('# 头部\n'));
});

test('rewriteOnlyBlock 将已导入文件改写为只含区块，且超 8 KB 时标记 exceedsLimit', () => {
  const oldImportedFile = '# 旧全局规则\n这一段已经被导入 rules/，不应保留两遍。\n';
  const hugeRules = '规则内容行\n'.repeat(600);
  const built = buildBlock({
    memoryRoot: '/Users/demo/my-ai-memory',
    sharedRules: hugeRules,
    toolRules: '',
  });

  assert.ok(built.byteLength > MAX_BLOCK_BYTES);
  assert.equal(built.exceedsLimit, true);

  const rewritten = upsertBlock(oldImportedFile, built.block, { rewriteOnlyBlock: true });
  assert.equal(rewritten.action, 'rewritten');
  assert.equal(rewritten.content, `${built.block}\n`);
  assert.ok(!rewritten.content.includes('旧全局规则'));
});
