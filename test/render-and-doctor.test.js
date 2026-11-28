'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { getEnabledAdapters } = require('../cli/lib/adapters');
const { writeLocalConfig, readState, writeState } = require('../cli/lib/state');
const { getOriginalBackupsDir, listBackupsForFile } = require('../cli/lib/backup');
const { applyToolPermissions } = require('../cli/lib/permissions');
const { runRender } = require('../cli/lib/render');
const { runDoctor, formatDoctorReport } = require('../cli/lib/doctor');

const KIT_ROOT = path.resolve(__dirname, '..');
const TEST_GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

function setupFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-render-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const memDir = path.join(root, 'my-ai-memory');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(memDir, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'skills', 'demo-skill'), { recursive: true });

  execFileSync('git', ['init'], { cwd: memDir, env: TEST_GIT_ENV, stdio: 'ignore' });
  execFileSync('git', ['config', '--local', 'user.name', '测试作者'], {
    cwd: memDir,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', '--local', 'user.email', 'author@example.com'], {
    cwd: memDir,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });

  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), 'repo-test-id\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({
      tools: ['claude-code', 'codex', 'antigravity'],
      sync: { intervalMinutes: 10 },
      skills: { exclude: {} },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '全局共享规则：默认中文。', 'utf8');
  fs.writeFileSync(path.join(memDir, 'rules', 'claude-code.md'), 'Claude 补充规则。', 'utf8');
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 个人概览\n后端工程师。\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'skills', 'demo-skill', 'SKILL.md'), '# Demo Skill\n', 'utf8');

  writeLocalConfig(home, {
    memoryPath: memDir,
    kitPath: KIT_ROOT,
    remoteUrl: '/tmp/bare.git',
    normalizedRemote: '/tmp/bare',
    branch: 'main',
    repoId: 'repo-test-id',
  });

  const env = { AI_MEMORY_HOME: home };
  return { root, home, memDir, env };
}

test('runRender 覆盖已导入文件改写为只含区块、普通文件保留前置内容、确保 rulesFile 父目录存在与跳过未安装工具', (t) => {
  const { home, memDir, env } = setupFixture(t);

  // 准备三类场景：.claude 普通已有文件、.codex 已导入文件、.gemini 目录存在但无 GEMINI.md
  const claudeFile = path.join(home, '.claude', 'CLAUDE.md');
  const geminiDir = path.join(home, '.gemini');
  const geminiFile = path.join(geminiDir, 'GEMINI.md');
  fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
  fs.mkdirSync(geminiDir, { recursive: true });

  fs.writeFileSync(claudeFile, '# 保留头\n用户自定义段落。\n', 'utf8');

  const codexFile = path.join(home, '.codex', 'AGENTS.md');
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });
  fs.writeFileSync(codexFile, '# 旧AGENTS规则（已导入rules，应改写为只含区块）\n', 'utf8');

  // 构造 state.json 中的 imported 字段并配置目录写权限
  const adapters = getEnabledAdapters(KIT_ROOT, ['claude-code', 'codex', 'antigravity'], {
    home,
    env,
  });
  const permRes = applyToolPermissions({ adapters, memoryPath: memDir, home });
  const initialState = readState(home);
  initialState.imported = [codexFile];
  initialState.permissions = permRes.permissions;
  writeState(home, initialState);

  const res1 = runRender({ home, env, kitPath: KIT_ROOT });
  assert.equal(res1.renderedTools.length, 3);
  assert.equal(res1.skippedTools.length, 0);

  // 1. 普通文件保留区块外内容且生成了安装前备份
  const claudeAfter = fs.readFileSync(claudeFile, 'utf8');
  assert.ok(claudeAfter.startsWith('# 保留头\n用户自定义段落。\n\n<!-- ai-memory-kit:begin'));
  assert.equal(listBackupsForFile(claudeFile, home).length, 1);

  // 2. 已导入文件先将原内容备份至 backups/original/，再改写为只含区块
  const codexAfter = fs.readFileSync(codexFile, 'utf8');
  assert.ok(codexAfter.startsWith('<!-- ai-memory-kit:begin'));
  assert.ok(!codexAfter.includes('旧AGENTS规则'));
  const savedState = readState(home);
  assert.ok(savedState.rewritten[codexFile]);
  assert.equal(path.dirname(savedState.rewritten[codexFile]), getOriginalBackupsDir(home));
  assert.equal(
    fs.readFileSync(savedState.rewritten[codexFile], 'utf8'),
    '# 旧AGENTS规则（已导入rules，应改写为只含区块）\n'
  );

  // 3. 原本不存在的 GEMINI.md 被新建且记录到 createdFiles
  assert.equal(fs.existsSync(geminiFile), true);
  assert.ok(savedState.createdFiles.includes(geminiFile));

  // 4. 重复执行结果不变，且不会重复堆积备份
  const res2 = runRender({ home, env, kitPath: KIT_ROOT });
  assert.equal(
    res2.renderedTools.every((item) => item.blockAction === 'unchanged'),
    true
  );
  assert.equal(listBackupsForFile(claudeFile, home).length, 1);
  assert.equal(listBackupsForFile(codexFile, home).length, 0);

  // 5. doctor 检查全部通过（platform 设为 linux，不检查后台定时任务）
  const docOk = runDoctor({ home, env, kitPath: KIT_ROOT, platform: 'linux' });
  assert.equal(docOk.ok, true);
  assert.ok(docOk.stats.memoryBytes > 0);
  assert.ok(docOk.stats.backupsBytes > 0);

  // 6. 验证当适配器 rulesFile 位于尚未创建的子目录而 toolDir 存在时，runRender 自动创建父目录
  const customKit = path.join(home, 'nested-kit');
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
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({ tools: ['antigravity'] }),
    'utf8'
  );
  runRender({ home, env, kitPath: customKit, memoryPath: memDir });
  assert.equal(
    fs.existsSync(path.join(home, '.gemini', 'config', 'rules', 'AGENTS.md')),
    true
  );
});

test('runRender 在区块被手动修改时备份后报错拒绝覆盖，--force 可强制修复', (t) => {
  const { home, memDir, env } = setupFixture(t);

  const claudeFile = path.join(home, '.claude', 'CLAUDE.md');
  fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
  fs.writeFileSync(claudeFile, '# 原文\n', 'utf8');
  applyToolPermissions({
    adapters: [{ id: 'claude-code', toolDir: path.join(home, '.claude') }],
    memoryPath: memDir,
    home,
  });

  // 仅创建 .claude 目录，codex 与 antigravity 目录不存在应被跳过
  const firstRender = runRender({ home, env, kitPath: KIT_ROOT });
  assert.equal(firstRender.skippedTools.length, 2);
  assert.equal(listBackupsForFile(claudeFile, home).length, 1);

  // 手动篡改入口区块内容
  const current = fs.readFileSync(claudeFile, 'utf8');
  const tampered = current.replace('全局共享规则：默认中文。', '我手动改了区块里的字');
  fs.writeFileSync(claudeFile, tampered, 'utf8');

  // 未加 force：备份当前文件并抛错，原文件保持篡改后内容不被覆盖
  assert.throws(
    () => runRender({ home, env, kitPath: KIT_ROOT, force: false }),
    (err) => err.code === 'BLOCK_MODIFIED' && /入口区块已被手动修改/.test(err.message)
  );
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), tampered);
  assert.equal(listBackupsForFile(claudeFile, home).length, 2);

  // doctor 检出区块异常与未安装工具目录异常
  const docBad = runDoctor({ home, env, kitPath: KIT_ROOT });
  assert.equal(docBad.ok, false);
  assert.ok(
    docBad.checks.some((c) => c.target === 'claude-code' && c.status === 'error' && /hash 不一致/.test(c.message))
  );
  assert.ok(
    docBad.checks.some((c) => c.target === 'codex' && c.status === 'error' && /工具目录不存在/.test(c.message))
  );

  // 传入 force: true 后强制覆盖修复（且因当前文件与最新备份相同，不会重复生成第 3 份冗余备份）
  runRender({ home, env, kitPath: KIT_ROOT, force: true });
  assert.ok(fs.readFileSync(claudeFile, 'utf8').includes('全局共享规则：默认中文。'));
  assert.equal(listBackupsForFile(claudeFile, home).length, 2);
});

test('runDoctor 检查超 8 KB 区块、超 80 行 identity.md、失效链接、权限缺失、仓库身份缺失、AGENTS.override.md、Antigravity 超 24 KB 与外部未安装项', (t) => {
  const { home, memDir, env } = setupFixture(t);

  fs.mkdirSync(path.join(home, '.claude', 'plugins'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });

  // Antigravity 原有前置内容 20000 字节，加入口区块后总文件超过 24000 字节
  fs.writeFileSync(path.join(home, '.gemini', 'GEMINI.md'), '前置规则段落\n'.repeat(1100), 'utf8');

  // 写入超过 8 KB 的规则与 85 行的 identity.md
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '超长规则内容片段\n'.repeat(400), 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'profile', 'identity.md'),
    Array.from({ length: 85 }, (_, i) => `第 ${i + 1} 行`).join('\n') + '\n',
    'utf8'
  );

  // 预置 skills-external.json 与 installed_plugins.json（superpowers 已装，missing-plugin 未装）
  fs.writeFileSync(
    path.join(memDir, 'skills-external.json'),
    JSON.stringify({
      skills: [{ name: 'missing-ext-skill', install: 'npx add x', tools: ['claude-code'] }],
      plugins: [
        { name: 'superpowers', tool: 'claude-code', install: 'claude plugin install superpowers' },
        { name: 'missing-plugin', tool: 'claude-code', install: 'claude plugin install missing-plugin' },
      ],
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: { 'superpowers@obra-superpowers': [{ version: '1.0.0' }] },
    }),
    'utf8'
  );

  runRender({ home, env, kitPath: KIT_ROOT });

  // 模拟 Codex 存在 AGENTS.override.md、移除仓库级 user.email、破坏一个链接且故意未配置 Claude/Codex 目录写权限
  fs.writeFileSync(path.join(home, '.codex', 'AGENTS.override.md'), '# Override\n', 'utf8');
  execFileSync('git', ['config', '--local', '--unset', 'user.email'], {
    cwd: memDir,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });
  const state = readState(home);
  fs.unlinkSync(state.links[0].linkPath);

  const report = runDoctor({ home, env, kitPath: KIT_ROOT });
  assert.equal(report.ok, false);
  assert.ok(report.checks.some((c) => c.category === 'size' && c.status === 'warn' && /8 KB/.test(c.message)));
  assert.ok(
    report.checks.some(
      (c) => c.target === 'antigravity' && c.status === 'warn' && /24,000 字节/.test(c.message)
    )
  );
  assert.ok(
    report.checks.some((c) => c.target === 'profile/identity.md' && c.status === 'warn' && /80 行/.test(c.message))
  );
  assert.ok(report.checks.some((c) => c.category === 'links' && c.status === 'error' && /链接缺失/.test(c.message)));
  assert.ok(
    report.checks.some((c) => c.target === 'git-author' && c.status === 'error' && /user\.email/.test(c.message))
  );
  assert.ok(
    report.checks.some(
      (c) => c.category === 'permission' && c.target === 'claude-code' && c.status === 'error'
    )
  );
  assert.ok(
    report.checks.some(
      (c) => c.category === 'permission' && c.target === 'codex' && c.status === 'error'
    )
  );
  assert.ok(
    report.checks.some(
      (c) => c.target === 'codex' && c.status === 'error' && /AGENTS\.override\.md/.test(c.message)
    )
  );
  assert.ok(
    report.checks.some(
      (c) => c.target === 'external-skill/missing-ext-skill' && c.status === 'warn'
    )
  );
  assert.ok(
    report.checks.some(
      (c) => c.target === 'external-plugin/missing-plugin' && c.status === 'warn'
    )
  );
  assert.equal(
    report.checks.some((c) => c.target === 'external-plugin/superpowers'),
    false
  );

  const formatted = formatDoctorReport(report);
  assert.ok(formatted.includes('[提示]'));
  assert.ok(formatted.includes('[异常]'));
  assert.ok(formatted.includes('存储统计：'));
});
