'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { resolveHome, expandHome, getConfigDir } = require('../cli/lib/home');
const { resolveAdapterPath, loadAdapters, getEnabledAdapters } = require('../cli/lib/adapters');

const KIT_ROOT = path.resolve(__dirname, '..');

test('resolveHome 优先使用 AI_MEMORY_HOME，其次使用 HOME', () => {
  const customHome = resolveHome({
    AI_MEMORY_HOME: '/tmp/fake-ai-home',
    HOME: '/Users/real-user',
  });
  assert.equal(customHome, path.resolve('/tmp/fake-ai-home'));

  const fallbackHome = resolveHome({
    AI_MEMORY_HOME: '   ',
    HOME: '/tmp/system-home',
  });
  assert.equal(fallbackHome, path.resolve('/tmp/system-home'));
});

test('expandHome 与 getConfigDir 正确展开主目录路径', () => {
  const home = '/tmp/mock-home';
  assert.equal(expandHome('~', home), '/tmp/mock-home');
  assert.equal(expandHome('~/.claude/CLAUDE.md', home), path.join(home, '.claude', 'CLAUDE.md'));
  assert.equal(expandHome('/var/custom/file.md', home), '/var/custom/file.md');
  assert.equal(getConfigDir(home), path.join(home, '.config', 'ai-memory-kit'));
});

test('resolveAdapterPath 支持 $CODEX_HOME 默认值与环境变量覆盖', () => {
  const home = '/tmp/mock-home';
  assert.equal(
    resolveAdapterPath('$CODEX_HOME/AGENTS.md', { home, env: {} }),
    path.join(home, '.codex', 'AGENTS.md')
  );
  assert.equal(
    resolveAdapterPath('$CODEX_HOME/AGENTS.md', { home, env: { CODEX_HOME: '/tmp/custom-codex' } }),
    path.join('/tmp/custom-codex', 'AGENTS.md')
  );
  assert.equal(
    resolveAdapterPath('$CODEX_HOME/AGENTS.md', { home, env: { CODEX_HOME: '~/alt-codex' } }),
    path.join(home, 'alt-codex', 'AGENTS.md')
  );
});

test('loadAdapters 与 getEnabledAdapters 加载仓库内三份适配器并校验未知工具', (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-adapters-'));
  t.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

  const env = { AI_MEMORY_HOME: tmpHome };
  const map = loadAdapters(KIT_ROOT, { home: tmpHome, env });
  assert.deepEqual([...map.keys()].sort(), ['antigravity', 'claude-code', 'codex']);

  const claude = map.get('claude-code');
  assert.equal(claude.rulesFile, path.join(tmpHome, '.claude', 'CLAUDE.md'));
  assert.equal(claude.toolDir, path.join(tmpHome, '.claude'));

  const codex = map.get('codex');
  assert.equal(codex.rulesFile, path.join(tmpHome, '.codex', 'AGENTS.md'));
  assert.equal(codex.toolDir, path.join(tmpHome, '.codex'));

  const enabled = getEnabledAdapters(KIT_ROOT, ['codex', 'claude-code'], { home: tmpHome, env });
  assert.deepEqual(enabled.map((a) => a.id), ['codex', 'claude-code']);

  assert.throws(
    () => getEnabledAdapters(KIT_ROOT, ['unknown-tool'], { home: tmpHome, env }),
    /未知的工具配置：unknown-tool/
  );

  // 验证可选 toolDir 字段：显式配置时按 toolDir 解析，未配置时默认取 rulesFile 所在目录
  const customKit = path.join(tmpHome, 'custom-kit');
  fs.mkdirSync(path.join(customKit, 'adapters'), { recursive: true });
  fs.writeFileSync(
    path.join(customKit, 'adapters', 'antigravity.json'),
    JSON.stringify({
      id: 'antigravity',
      rulesFile: '~/.gemini/config/rules/AGENTS.md',
      skillsDir: '~/.gemini/config/skills',
      toolDir: '~/.gemini',
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(customKit, 'adapters', 'default-dir.json'),
    JSON.stringify({
      id: 'default-dir',
      rulesFile: '~/.custom-tool/RULES.md',
      skillsDir: '~/.custom-tool/skills',
    }),
    'utf8'
  );
  const customMap = loadAdapters(customKit, { home: tmpHome, env });
  assert.equal(
    customMap.get('antigravity').rulesFile,
    path.join(tmpHome, '.gemini', 'config', 'rules', 'AGENTS.md')
  );
  assert.equal(customMap.get('antigravity').toolDir, path.join(tmpHome, '.gemini'));
  assert.equal(customMap.get('default-dir').toolDir, path.join(tmpHome, '.custom-tool'));
});
