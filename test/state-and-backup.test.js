'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  readLocalConfig,
  writeLocalConfig,
  readState,
  writeState,
} = require('../cli/lib/state');
const {
  MAX_BACKUPS_PER_FILE,
  getOriginalBackupsDir,
  backupFile,
  backupOriginalFile,
  listBackupsForFile,
} = require('../cli/lib/backup');

test('state.js 在文件不存在时返回默认结构，并正确持久化 local.json 与 state.json', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-state-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  assert.equal(readLocalConfig(home), null);
  assert.deepEqual(readState(home), {
    imported: [],
    rewritten: {},
    createdFiles: [],
    managedFiles: [],
    links: [],
    permissions: [],
  });

  const localData = {
    memoryPath: '/tmp/my-ai-memory',
    kitPath: '/tmp/ai-memory-kit',
    remoteUrl: 'git@github.com:user/my-ai-memory.git',
    normalizedRemote: 'github.com/user/my-ai-memory',
    branch: 'main',
    repoId: 'repo-123',
  };
  writeLocalConfig(home, localData);
  assert.deepEqual(readLocalConfig(home), localData);

  // 模拟外部只写入了部分字段（例如计划③的 import 只写了 imported）
  const partialStatePath = path.join(home, '.config', 'ai-memory-kit', 'state.json');
  fs.writeFileSync(partialStatePath, JSON.stringify({ imported: ['/tmp/a/CLAUDE.md'] }), 'utf8');
  const loadedState = readState(home);
  assert.deepEqual(loadedState.imported, ['/tmp/a/CLAUDE.md']);
  assert.deepEqual(loadedState.rewritten, {});
  assert.deepEqual(loadedState.links, []);
  assert.deepEqual(loadedState.permissions, []);

  loadedState.managedFiles.push('/tmp/a/CLAUDE.md');
  writeState(home, loadedState);
  assert.deepEqual(readState(home).managedFiles, ['/tmp/a/CLAUDE.md']);
});

test('backupFile 保留最近 10 份轮转备份、最新备份内容相同时不再新建备份，backupOriginalFile 独立存放在 backups/original/', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-backup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const fileA = path.join(home, '.claude', 'CLAUDE.md');
  const fileB = path.join(home, '.codex', 'AGENTS.md');
  fs.mkdirSync(path.dirname(fileA), { recursive: true });
  fs.mkdirSync(path.dirname(fileB), { recursive: true });

  // 不存在的文件返回 null
  assert.equal(backupFile(fileA, home), null);
  assert.equal(backupOriginalFile(fileA, home), null);

  // 先对 fileA 生成一份导入前原始备份（存放在 backups/original/）
  fs.writeFileSync(fileA, '导入前初始原文', 'utf8');
  const origBackupA = backupOriginalFile(fileA, home);
  assert.equal(path.dirname(origBackupA), getOriginalBackupsDir(home));
  assert.equal(fs.readFileSync(origBackupA, 'utf8'), '导入前初始原文');

  // 对 fileA 连续触发 12 次不同内容的普通轮转备份
  for (let i = 1; i <= 12; i += 1) {
    fs.writeFileSync(fileA, `版本-${i}`, 'utf8');
    backupFile(fileA, home);
  }

  // 当最新一份普通备份（版本-12）与当前文件内容完全相同时，重复调用 backupFile 不再新建备份，也不会挤掉旧备份
  const backupsBeforeDup = listBackupsForFile(fileA, home);
  const latestPath = backupsBeforeDup[backupsBeforeDup.length - 1];
  assert.equal(backupFile(fileA, home), latestPath);
  assert.equal(backupFile(fileA, home), latestPath);
  assert.deepEqual(listBackupsForFile(fileA, home), backupsBeforeDup);

  // 对 fileB 备份 2 次，验证互不干扰
  fs.writeFileSync(fileB, 'Codex-1', 'utf8');
  backupFile(fileB, home);
  fs.writeFileSync(fileB, 'Codex-2', 'utf8');
  backupFile(fileB, home);

  const backupsA = listBackupsForFile(fileA, home);
  const backupsB = listBackupsForFile(fileB, home);

  assert.equal(backupsA.length, MAX_BACKUPS_PER_FILE);
  assert.equal(backupsB.length, 2);

  // 普通备份最早的第 1、2 份已被淘汰，保留的是版本 3 至版本 12
  assert.equal(fs.readFileSync(backupsA[0], 'utf8'), '版本-3');
  assert.equal(fs.readFileSync(backupsA[9], 'utf8'), '版本-12');

  // backups/original/ 中的导入前原始备份不受 10 份轮转淘汰影响
  assert.equal(fs.existsSync(origBackupA), true);
  assert.equal(fs.readFileSync(origBackupA, 'utf8'), '导入前初始原文');
});
