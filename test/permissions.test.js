'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { listBackupsForFile } = require('../cli/lib/backup');
const {
  hasClaudeDirPermission,
  ensureClaudeDirPermission,
  removeClaudeDirPermission,
  hasCodexWritableRoot,
  ensureCodexWritableRoot,
  removeCodexWritableRoot,
  applyToolPermissions,
  removeRecordedPermissions,
} = require('../cli/lib/permissions');

test('Claude settings.json：文件不存在、保留已有配置增补、已存在不重复添加、备份与只卸载自身添加项', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-perm-claude-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const memPath = '/Users/demo/my-ai-memory';
  const settingsPath = path.join(home, '.claude', 'settings.json');

  // 子场景 A：文件不存在时新建，卸载后清理空文件
  const created = ensureClaudeDirPermission(settingsPath, memPath, { home });
  assert.equal(created.changed, true);
  assert.equal(hasClaudeDirPermission(settingsPath, memPath), true);
  assert.equal(removeClaudeDirPermission(created.record), true);
  assert.equal(fs.existsSync(settingsPath), false);

  // 子场景 B：已有其他配置与其他目录时，先备份再增补，重复执行不重复添加，卸载只移除自己加的那一项
  const initialObj = {
    model: 'sonnet',
    permissions: {
      allow: ['Read'],
      additionalDirectories: ['/Users/demo/other-shared'],
    },
  };
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, `${JSON.stringify(initialObj, null, 2)}\n`, 'utf8');

  const added = ensureClaudeDirPermission(settingsPath, memPath, { home });
  assert.equal(added.changed, true);
  assert.equal(added.alreadyPresent, false);
  assert.equal(listBackupsForFile(settingsPath, home).length, 1);

  const afterAdd = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(afterAdd.model, 'sonnet');
  assert.deepEqual(afterAdd.permissions.allow, ['Read']);
  assert.deepEqual(afterAdd.permissions.additionalDirectories, [
    '/Users/demo/other-shared',
    memPath,
  ]);

  // 已存在时再次执行不重复添加，也不新增备份
  const dup = ensureClaudeDirPermission(settingsPath, memPath, { home });
  assert.equal(dup.changed, false);
  assert.equal(dup.alreadyPresent, true);
  assert.equal(listBackupsForFile(settingsPath, home).length, 1);

  // 卸载只移除 memPath，保留其他目录和其他配置
  assert.equal(removeClaudeDirPermission(added.record), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, 'utf8')), initialObj);
});

test('Codex config.toml 覆盖四种情况：文件不存在、表不存在、表存在但无 writable_roots、已有其他元素', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-perm-codex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const memPath = '/Users/demo/my-ai-memory';

  // 情况 1：文件不存在
  const toml1 = path.join(home, 'case1', 'config.toml');
  const res1 = ensureCodexWritableRoot(toml1, memPath, { home });
  assert.equal(res1.changed, true);
  assert.equal(hasCodexWritableRoot(toml1, memPath), true);
  assert.match(
    fs.readFileSync(toml1, 'utf8'),
    /^\[sandbox_workspace_write\]\nwritable_roots = \["\/Users\/demo\/my-ai-memory"\]\n$/
  );
  assert.equal(removeCodexWritableRoot(res1.record), true);
  assert.equal(fs.existsSync(toml1), false);

  // 情况 2：文件存在，但 [sandbox_workspace_write] 表不存在
  const toml2 = path.join(home, 'case2', 'config.toml');
  fs.mkdirSync(path.dirname(toml2), { recursive: true });
  const case2Original = 'model = "gpt-5-codex"\n\n[mcp_servers.demo]\ncommand = "npx"\n';
  fs.writeFileSync(toml2, case2Original, 'utf8');

  const res2 = ensureCodexWritableRoot(toml2, memPath, { home });
  assert.equal(res2.changed, true);
  assert.equal(listBackupsForFile(toml2, home).length, 1);
  assert.equal(hasCodexWritableRoot(toml2, memPath), true);
  assert.ok(fs.readFileSync(toml2, 'utf8').startsWith(case2Original));
  assert.equal(removeCodexWritableRoot(res2.record), true);
  assert.equal(fs.readFileSync(toml2, 'utf8'), case2Original);

  // 情况 3：[sandbox_workspace_write] 表存在，但表内无 writable_roots
  const toml3 = path.join(home, 'case3', 'config.toml');
  fs.mkdirSync(path.dirname(toml3), { recursive: true });
  const case3Original = [
    'model = "gpt-5-codex"',
    '',
    '[sandbox_workspace_write]',
    'network_access = false',
    '',
    '[projects."/Users/demo/app"]',
    'trust_level = "trusted"',
    '',
  ].join('\n');
  fs.writeFileSync(toml3, case3Original, 'utf8');

  const res3 = ensureCodexWritableRoot(toml3, memPath, { home });
  assert.equal(res3.changed, true);
  assert.equal(listBackupsForFile(toml3, home).length, 1);
  assert.equal(hasCodexWritableRoot(toml3, memPath), true);
  const case3After = fs.readFileSync(toml3, 'utf8');
  assert.ok(case3After.includes('network_access = false'));
  assert.ok(case3After.includes('[projects."/Users/demo/app"]'));
  assert.equal(removeCodexWritableRoot(res3.record), true);
  assert.equal(fs.readFileSync(toml3, 'utf8'), case3Original);

  // 情况 4：已有其他元素（含多行与单行注释），不重复添加，卸载只移除新增的那一项
  const toml4 = path.join(home, 'case4', 'config.toml');
  fs.mkdirSync(path.dirname(toml4), { recursive: true });
  const case4Original = [
    '[sandbox_workspace_write]',
    'writable_roots = [',
    '  "/Users/demo/existing-a",',
    "  '/Users/demo/existing-b',",
    '] # 保留行尾注释',
    'network_access = true',
    '',
  ].join('\n');
  fs.writeFileSync(toml4, case4Original, 'utf8');

  const res4 = ensureCodexWritableRoot(toml4, memPath, { home });
  assert.equal(res4.changed, true);
  assert.equal(listBackupsForFile(toml4, home).length, 1);
  assert.equal(hasCodexWritableRoot(toml4, memPath), true);
  assert.equal(hasCodexWritableRoot(toml4, '/Users/demo/existing-a'), true);
  assert.equal(hasCodexWritableRoot(toml4, '/Users/demo/existing-b'), true);

  // 已存在时重复调用不重复添加
  const res4Dup = ensureCodexWritableRoot(toml4, memPath, { home });
  assert.equal(res4Dup.changed, false);
  assert.equal(res4Dup.alreadyPresent, true);

  // 卸载只移除 memPath，原有两项与 network_access 保持存在
  assert.equal(removeCodexWritableRoot(res4.record), true);
  assert.equal(hasCodexWritableRoot(toml4, memPath), false);
  assert.equal(hasCodexWritableRoot(toml4, '/Users/demo/existing-a'), true);
  assert.equal(hasCodexWritableRoot(toml4, '/Users/demo/existing-b'), true);
  assert.ok(fs.readFileSync(toml4, 'utf8').includes('network_access = true'));
});

test('applyToolPermissions 与 removeRecordedPermissions 跨工具协同且保持重复 install 幂等', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-perm-both-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const claudeDir = path.join(home, '.claude');
  const codexDir = path.join(home, '.codex');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });

  const adapters = [
    { id: 'claude-code', toolDir: claudeDir },
    { id: 'codex', toolDir: codexDir },
  ];
  const memPath = '/Users/demo/my-ai-memory';

  const run1 = applyToolPermissions({ adapters, memoryPath: memPath, home, previousPermissions: [] });
  assert.equal(run1.permissions.length, 2);

  // 第二次重复 install：传入 previousPermissions，仍保留受管记录以便将来卸载移除
  const run2 = applyToolPermissions({
    adapters,
    memoryPath: memPath,
    home,
    previousPermissions: run1.permissions,
  });
  assert.equal(run2.permissions.length, 2);

  const removed = removeRecordedPermissions(run2.permissions);
  assert.equal(removed.removed.length, 2);
  assert.equal(fs.existsSync(path.join(claudeDir, 'settings.json')), false);
  assert.equal(fs.existsSync(path.join(codexDir, 'config.toml')), false);
});
