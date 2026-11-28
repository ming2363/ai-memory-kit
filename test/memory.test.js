'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  normalizeRemoteUrl,
  readRepoId,
  readMemoryConfig,
  readExternalManifest,
  readToolRules,
  listSkillDirs,
  loadMemoryRepo,
} = require('../cli/lib/memory');

test('normalizeRemoteUrl 将 SSH、HTTPS 与本地路径规范化为统一格式', () => {
  assert.equal(normalizeRemoteUrl('git@github.com:org/my-ai-memory.git'), 'github.com/org/my-ai-memory');
  assert.equal(normalizeRemoteUrl('https://github.com/org/my-ai-memory.git/'), 'github.com/org/my-ai-memory');
  assert.equal(normalizeRemoteUrl('ssh://git@gitlab.example.com/team/mem.git'), 'gitlab.example.com/team/mem');
  assert.equal(normalizeRemoteUrl('/tmp/repos/bare-memory.git'), '/tmp/repos/bare-memory');
});

test('loadMemoryRepo 完整读取仓库 ID、配置（含 author）、外部技能清单、规则与含 SKILL.md 的技能目录', (t) => {
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-repo-'));
  t.after(() => fs.rmSync(memDir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), '  repo-uuid-001 \n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({
      tools: ['claude-code', 'codex'],
      skills: { exclude: { codex: ['only-claude'] } },
      author: { name: ' 林远舟 ', email: ' lin@example.com ' },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(memDir, 'skills-external.json'),
    JSON.stringify({
      skills: [{ name: 'officecli', install: 'npm i -g officecli', tools: ['claude-code'] }],
      plugins: [{ name: 'superpowers', tool: 'claude-code', install: 'claude plugin install superpowers' }],
    }),
    'utf8'
  );

  fs.mkdirSync(path.join(memDir, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '# 共享规则\r\n默认中文\r\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'rules', 'claude-code.md'), '# Claude 专属\n', 'utf8');

  // 有效 skill（含 SKILL.md）与无效目录（无 SKILL.md）
  fs.mkdirSync(path.join(memDir, 'skills', 'alpha-skill'), { recursive: true });
  fs.writeFileSync(path.join(memDir, 'skills', 'alpha-skill', 'SKILL.md'), '# Alpha\n', 'utf8');
  fs.mkdirSync(path.join(memDir, 'skills', 'empty-dir'), { recursive: true });

  const loaded = loadMemoryRepo(memDir);
  assert.equal(loaded.repoId, 'repo-uuid-001');
  assert.deepEqual(loaded.config.tools, ['claude-code', 'codex']);
  assert.equal(loaded.config.sync.intervalMinutes, 10);
  assert.deepEqual(loaded.config.skills.exclude, { codex: ['only-claude'] });
  assert.deepEqual(loaded.config.author, { name: '林远舟', email: 'lin@example.com' });
  assert.deepEqual(loaded.skills, [
    { name: 'alpha-skill', dirPath: path.join(memDir, 'skills', 'alpha-skill') },
  ]);

  const ext = readExternalManifest(memDir);
  assert.equal(ext.skills.length, 1);
  assert.equal(ext.plugins.length, 1);

  const claudeRules = readToolRules(memDir, 'claude-code');
  assert.equal(claudeRules.shared, '# 共享规则\n默认中文');
  assert.equal(claudeRules.toolSpecific, '# Claude 专属');

  const codexRules = readToolRules(memDir, 'codex');
  assert.equal(codexRules.shared, '# 共享规则\n默认中文');
  assert.equal(codexRules.toolSpecific, '');
});

test('readRepoId 与 readMemoryConfig 在缺失必要文件时抛出中文错误，readExternalManifest 缺失时返回空结构', (t) => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-empty-'));
  t.after(() => fs.rmSync(emptyDir, { recursive: true, force: true }));

  assert.throws(() => readRepoId(emptyDir), /缺少记忆库标识文件/);
  assert.throws(() => readMemoryConfig(emptyDir), /缺少记忆库配置文件/);
  assert.deepEqual(readExternalManifest(emptyDir), { skills: [], plugins: [] });
  assert.deepEqual(listSkillDirs(path.join(emptyDir, 'nonexistent')), []);
});
