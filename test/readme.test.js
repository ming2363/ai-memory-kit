'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildMemoryReadme, writeMemoryReadme } = require('../cli/lib/readme');
const { buildBlock } = require('../cli/lib/block');
const { runInstall } = require('../cli/lib/install');
const { runRender } = require('../cli/lib/render');
const { runSync } = require('../cli/lib/sync');

const KIT_ROOT = path.resolve(__dirname, '..');
const EXAMPLES_ROOT = path.join(KIT_ROOT, 'examples');
const TEST_GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  AI_MEMORY_DISABLE_GITLEAKS: '1',
  LC_ALL: 'C',
};

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

test('buildMemoryReadme 对完整示例库生成全部小节、正确相对链接、状态统计与徽章，且不含时间戳', () => {
  const content = buildMemoryReadme(EXAMPLES_ROOT);
  const committedExampleReadme = fs.readFileSync(path.join(EXAMPLES_ROOT, 'README.md'), 'utf8');

  // 验证 examples/README.md 与函数生成结果完全一致
  assert.equal(committedExampleReadme, content);

  // 1. 居中标题与静态徽章
  assert.ok(content.includes('<div align="center">'));
  assert.ok(content.includes('# 🧠 AI 眼中的我'));
  assert.ok(content.includes('![项目档案](https://img.shields.io/badge/项目档案-2-2563EB)'));
  assert.ok(content.includes('![自写 Skills](https://img.shields.io/badge/自写_Skills-1-059669)'));
  assert.ok(content.includes('![Claude Code](https://img.shields.io/badge/Claude_Code-已启用-D97757)'));
  assert.ok(content.includes('![Codex](https://img.shields.io/badge/Codex-已启用-412991)'));
  assert.ok(content.includes('![Antigravity](https://img.shields.io/badge/Antigravity-已启用-4285F4)'));

  // 2. 各小节按顺序出现
  const sectionOrder = [
    '# 🧠 AI 眼中的我',
    '## 🪪 我是谁',
    '## 🛠️ 技术栈与工具',
    '## 📁 项目档案',
    '## 🧩 Skills',
    '## 📏 AI 遵守的规则',
    '## 🔄 自动生成说明',
  ];
  let lastIdx = -1;
  for (const heading of sectionOrder) {
    const idx = content.indexOf(heading);
    assert.ok(idx > lastIdx, `小节顺序或存在性不正确：${heading}`);
    lastIdx = idx;
  }

  // 3. 🪪 我是谁 与 🛠️ 技术栈与工具：去掉一级标题，二级标题降为三级
  assert.ok(!content.includes('\n# 个人概览\n'));
  assert.ok(!content.includes('\n# 技术栈与常用工具\n'));
  assert.ok(content.includes('### 身份与职责'));
  assert.ok(content.includes('### 编程语言与框架'));

  // 4. 📁 项目档案：相对链接指向 projects/xxx.md，含状态统计与状态 emoji
  assert.ok(content.includes('🟢 进行中 2'));
  assert.ok(content.includes('[aurora-grid-ems](projects/aurora-grid-ems.md)'));
  assert.ok(content.includes('[nebula-clear-hub](projects/nebula-clear-hub.md)'));
  assert.ok(content.includes('| 🟢 进行中 |'));
  assert.ok(!content.includes('](../projects/'));

  // 5. 🧩 Skills：自写 skill 链接、第三方 skill 来源与适用工具、Claude 插件
  assert.ok(content.includes('[api-error-catalog](skills/api-error-catalog/SKILL.md)'));
  assert.ok(
    content.includes(
      '[starwave-fictional/mermaid-topology-helper](https://github.com/starwave-fictional/mermaid-topology-helper)'
    )
  );
  assert.ok(content.includes('claude-code · codex'));
  assert.ok(content.includes('- `protocol-inspector`'));

  // 6. 📏 AI 遵守的规则：shared.md 二级标题链接与各工具规则二级标题（无则写"无"）
  assert.ok(content.includes('- [默认语言](rules/shared.md)'));
  assert.ok(content.includes('- [方案与代码质量](rules/shared.md)'));
  assert.ok(content.includes('- [Git 与环境安全](rules/shared.md)'));
  assert.ok(content.includes('| 🟠 Claude Code | [rules/claude-code.md](rules/claude-code.md) | 无 |'));
  assert.ok(content.includes('| 🟣 Codex | [rules/codex.md](rules/codex.md) | 无 |'));
  assert.ok(content.includes('| 🔵 Antigravity | [rules/antigravity.md](rules/antigravity.md) | 无 |'));

  // 7. 🔄 结尾说明与无时间戳校验
  assert.ok(content.includes('根据记忆库内容自动生成，改档案即可，不要直接改本文件'));
  assert.ok(!/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(content));
});

test('源文件缺失时跳过对应小节不报错，且正确处理多状态 emoji 统计与超 60 字 skill 说明截断', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-readme-partial-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  // 1. 完全空白目录：仅输出头部与结尾说明，跳过所有缺失小节且不抛错
  const emptyReadme = buildMemoryReadme(root);
  assert.ok(emptyReadme.includes('# 🧠 AI 眼中的我'));
  assert.ok(!emptyReadme.includes('## 🪪 我是谁'));
  assert.ok(!emptyReadme.includes('## 🛠️ 技术栈与工具'));
  assert.ok(!emptyReadme.includes('## 📁 项目档案'));
  assert.ok(!emptyReadme.includes('## 🧩 Skills'));
  assert.ok(!emptyReadme.includes('## 📏 AI 遵守的规则'));
  assert.ok(emptyReadme.includes('## 🔄 自动生成说明'));

  // 2. 构造多状态项目表与超 60 字 description 的 skill
  fs.mkdirSync(path.join(root, 'projects'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'projects', '_index.md'),
    [
      '# 项目清单',
      '',
      '| 名称 | 一句话说明 | 仓库标识 | 状态 |',
      '|---|---|---|---|',
      '| [proj-a](proj-a.md) | 项目 A | github.com/u/a | 进行中 |',
      '| [proj-b](projects/proj-b.md) | 项目 B | github.com/u/b | 已发布 |',
      '| proj-c | 项目 C | github.com/u/c | 已交付 |',
      '| [proj-d](./proj-d.md) | 项目 D | local:d | 不确定 |',
      '| [proj-e](proj-e.md) | 项目 E | local:e | 归档 |',
    ].join('\n'),
    'utf8'
  );

  const longDesc =
    '这是一段超过六十个字符的超长技能描述文本，用于验证生成记忆库首页表格时能够准确截断到六十个字并在末尾附上省略号不会撑破表格布局。';
  fs.mkdirSync(path.join(root, 'skills', 'long-skill'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'skills', 'long-skill', 'SKILL.md'),
    `---\nname: long-skill\ndescription: ${longDesc}\n---\n# Long Skill\n`,
    'utf8'
  );

  const partialReadme = buildMemoryReadme(root);
  assert.ok(
    partialReadme.includes('🟢 进行中 1 · ✅ 已发布 1 · ✅ 已交付 1 · ❔ 不确定 1 · 归档 1')
  );
  assert.ok(partialReadme.includes('[proj-a](projects/proj-a.md)'));
  assert.ok(partialReadme.includes('[proj-b](projects/proj-b.md)'));
  assert.ok(partialReadme.includes('[proj-c](projects/proj-c.md)'));
  assert.ok(partialReadme.includes('[proj-d](projects/proj-d.md)'));
  assert.ok(partialReadme.includes('| 🟢 进行中 |'));
  assert.ok(partialReadme.includes('| ✅ 已发布 |'));
  assert.ok(partialReadme.includes('| ✅ 已交付 |'));
  assert.ok(partialReadme.includes('| ❔ 不确定 |'));
  assert.ok(partialReadme.includes('| 归档 |'));

  const expectedTruncated = `${Array.from(longDesc).slice(0, 60).join('')}…`;
  assert.ok(partialReadme.includes(`| [long-skill](skills/long-skill/SKILL.md) | ${expectedTruncated} |`));
});

test('writeMemoryReadme 在内容不变时返回 changed=false 且不改写文件，入口区块写入规则提示不要修改 README.md', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-readme-write-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.mkdirSync(path.join(root, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(root, 'profile', 'identity.md'), '# 个人概览\n## 角色\n后端开发\n', 'utf8');

  const first = writeMemoryReadme(root);
  assert.equal(first.changed, true);
  assert.equal(first.path, path.join(root, 'README.md'));
  assert.equal(fs.existsSync(first.path), true);

  const fixedMtime = new Date(2025, 0, 1, 0, 0, 0);
  fs.utimesSync(first.path, fixedMtime, fixedMtime);

  const second = writeMemoryReadme(root);
  assert.equal(second.changed, false);
  assert.equal(second.path, first.path);
  assert.equal(fs.statSync(first.path).mtimeMs, fixedMtime.getTime());

  // 修改源文件后再次调用返回 changed=true
  fs.writeFileSync(
    path.join(root, 'profile', 'identity.md'),
    '# 个人概览\n## 角色\n后端与 AI 架构师\n',
    'utf8'
  );
  const third = writeMemoryReadme(root);
  assert.equal(third.changed, true);
  assert.ok(fs.readFileSync(first.path, 'utf8').includes('后端与 AI 架构师'));

  // 验证入口区块写入规则包含不要修改根目录 README.md 的要求
  const built = buildBlock({ memoryRoot: root, sharedRules: '', toolRules: '' });
  assert.ok(built.block.includes('不要修改记忆库根目录的 README.md（自动生成）'));
});

test('runRender 自动生成 README.md，且 sync 将更新后的 README.md 与档案改动一起提交并推送', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-readme-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const bareRemote = path.join(root, 'remote.git');
  const memDir = path.join(root, 'my-ai-memory');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  git(['init', '--bare', bareRemote], root);

  fs.mkdirSync(path.join(memDir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'rules'), { recursive: true });
  git(['init'], memDir);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], memDir);
  git(['config', '--local', 'user.name', '测试作者'], memDir);
  git(['config', '--local', 'user.email', 'tester@private.local'], memDir);

  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), 'readme-sync-id-001\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({ tools: ['claude-code'], sync: { intervalMinutes: 10 }, skills: { exclude: {} } }),
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 个人概览\n## 职责\n初始职责\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'projects', '_index.md'),
    '# 项目清单\n\n| 名称 | 一句话说明 | 仓库标识 | 状态 |\n|---|---|---|---|\n| [demo](demo.md) | 示例项目 | github.com/u/demo | 进行中 |\n',
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '# 共享规则\n\n## 语言\n中文。\n', 'utf8');

  git(['add', '.'], memDir);
  git(['commit', '-m', 'init without readme'], memDir);
  git(['remote', 'add', 'origin', bareRemote], memDir);
  git(['push', '-u', 'origin', 'main'], memDir);

  const env = { ...TEST_GIT_ENV, AI_MEMORY_HOME: home };
  runInstall({ memoryRoot: memDir, kitPath: KIT_ROOT, home, env, platform: 'darwin', stdout: null });

  // install 内部调用 runRender，已自动在记忆库根目录生成 README.md
  const readmePath = path.join(memDir, 'README.md');
  assert.equal(fs.existsSync(readmePath), true);
  assert.ok(fs.readFileSync(readmePath, 'utf8').includes('初始职责'));

  // 再次调用 runRender，README 内容未变时 readme.changed 为 false
  const renderRes = runRender({ home, env, kitPath: KIT_ROOT, memoryPath: memDir });
  assert.equal(renderRes.readme.changed, false);

  // 修改档案后执行 sync，验证 README.md 自动更新并与档案改动进入同一次提交
  fs.writeFileSync(
    path.join(memDir, 'profile', 'identity.md'),
    '# 个人概览\n## 职责\n更新后的核心架构职责\n',
    'utf8'
  );

  const syncRes = await runSync({ home, env, kitPath: KIT_ROOT, platform: 'linux' });
  assert.equal(syncRes.ok, true, syncRes.message);
  assert.equal(syncRes.pushed, true);
  assert.deepEqual(syncRes.committedFiles, ['README.md', 'profile/identity.md']);

  const headFiles = git(['show', '--name-only', '--format=', 'HEAD'], memDir).split('\n');
  assert.deepEqual(headFiles, ['README.md', 'profile/identity.md']);
  assert.ok(fs.readFileSync(readmePath, 'utf8').includes('更新后的核心架构职责'));

  const remoteFiles = git(['ls-tree', '-r', '--name-only', 'refs/heads/main'], bareRemote).split('\n');
  assert.ok(remoteFiles.includes('README.md'));
});
