'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadMemoryRepo, readToolRules } = require('../cli/lib/memory');
const { buildBlock, MAX_BLOCK_BYTES } = require('../cli/lib/block');
const { countLines, IDENTITY_MAX_LINES } = require('../cli/lib/doctor');

const KIT_ROOT = path.resolve(__dirname, '..');

test('内置 skills (memory-update 与 memory-bootstrap) 存在、frontmatter 完整且明确禁止执行 git 命令', () => {
  const updatePath = path.join(KIT_ROOT, 'skills', 'memory-update', 'SKILL.md');
  const bootstrapPath = path.join(KIT_ROOT, 'skills', 'memory-bootstrap', 'SKILL.md');

  assert.equal(fs.existsSync(updatePath), true);
  assert.equal(fs.existsSync(bootstrapPath), true);

  const updateContent = fs.readFileSync(updatePath, 'utf8');
  assert.match(updateContent, /^---\nname:\s*memory-update\ndescription:.*记一下.*整理记忆/s);
  assert.ok(updateContent.includes('8 KB') || updateContent.includes('8192'));
  assert.ok(updateContent.includes('80 行'));
  assert.ok(updateContent.includes('禁止执行任何 git 命令'));

  const bootstrapContent = fs.readFileSync(bootstrapPath, 'utf8');
  assert.match(bootstrapContent, /^---\nname:\s*memory-bootstrap\ndescription:/s);
  assert.ok(bootstrapContent.includes('rules/shared.md'));
  assert.ok(bootstrapContent.includes('profile/identity.md'));
  assert.ok(bootstrapContent.includes('6 个固定章节'));
  assert.ok(bootstrapContent.includes('禁止执行任何 git 命令'));
});

test('examples/ 包含完整虚构人物记忆库、至少 2 个项目档案且符合 8 KB 与 80 行上限', () => {
  const examplesRoot = path.join(KIT_ROOT, 'examples');
  const loaded = loadMemoryRepo(examplesRoot);

  assert.equal(loaded.repoId, '00000000-0000-4000-8000-000000000001');
  assert.deepEqual(loaded.config.tools, ['claude-code', 'codex', 'antigravity']);
  assert.ok(loaded.skills.length >= 1);

  // 验证 identity.md 行数不超过 80 行
  const identityText = fs.readFileSync(path.join(examplesRoot, 'profile', 'identity.md'), 'utf8');
  const lines = countLines(identityText);
  assert.ok(lines > 0 && lines <= IDENTITY_MAX_LINES, `identity.md 行数超限：${lines}`);

  // 验证每个工具渲染出的入口区块不超过 8 KB
  for (const toolId of loaded.config.tools) {
    const { shared, toolSpecific } = readToolRules(examplesRoot, toolId);
    const built = buildBlock({
      memoryRoot: examplesRoot,
      sharedRules: shared,
      toolRules: toolSpecific,
    });
    assert.equal(built.exceedsLimit, false, `${toolId} 区块超出 ${MAX_BLOCK_BYTES} 字节`);
  }

  // 验证至少 2 个项目档案，且每个项目档案都具备 6 个固定章节
  const projectsDir = path.join(examplesRoot, 'projects');
  const projectFiles = fs
    .readdirSync(projectsDir)
    .filter((f) => f.endsWith('.md') && f !== '_index.md');
  assert.ok(projectFiles.length >= 2);

  for (const file of projectFiles) {
    const content = fs.readFileSync(path.join(projectsDir, file), 'utf8');
    assert.ok(content.includes('## 1. 目标与背景'), `${file} 缺少章节 1`);
    assert.ok(content.includes('## 2. 架构'), `${file} 缺少章节 2`);
    assert.ok(content.includes('## 3. 核心流程'), `${file} 缺少章节 3`);
    assert.ok(content.includes('## 4. 关键决策'), `${file} 缺少章节 4`);
    assert.ok(content.includes('## 5. 当前进展与下一步'), `${file} 缺少章节 5`);
    assert.ok(content.includes('## 6. 代码在哪里'), `${file} 缺少章节 6`);
  }
});

test('spec/ 方法论文档与框架 README.md 完整覆盖第 4、6、7 节规范及新电脑 3 条安装命令', () => {
  const specPath = path.join(KIT_ROOT, 'spec', 'memory-spec.md');
  const readmePath = path.join(KIT_ROOT, 'README.md');

  assert.equal(fs.existsSync(specPath), true);
  assert.equal(fs.existsSync(readmePath), true);

  const specText = fs.readFileSync(specPath, 'utf8');
  assert.ok(specText.includes('私有记忆库结构与编写规范'));
  assert.ok(specText.includes('工具适配机制'));
  assert.ok(specText.includes('核心工作流'));
  assert.ok(specText.includes('8 KB'));
  assert.ok(specText.includes('80 行'));

  const readmeText = fs.readFileSync(readmePath, 'utf8');
  assert.ok(readmeText.includes('git clone'));
  assert.ok(readmeText.includes('node ~/ai-memory-kit/cli/index.js install ~/my-ai-memory'));
});
