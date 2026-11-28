'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { LAUNCHD_LABEL, getLaunchAgentPlistPath } = require('../cli/lib/launchd');
const { appendSyncLog } = require('../cli/lib/sync-log');
const { writeState, readState } = require('../cli/lib/state');
const { writeMemoryReadme } = require('../cli/lib/readme');
const { runCli } = require('../cli/index');

const KIT_ROOT = path.resolve(__dirname, '..');
const TEST_GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  AI_MEMORY_DISABLE_GITLEAKS: '1',
};

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createMockStream() {
  let buf = '';
  return {
    write(chunk) {
      buf += String(chunk);
    },
    output() {
      return buf;
    },
  };
}

function setupRepo(root) {
  const bare = path.join(root, 'bare.git');
  const memDir = path.join(root, 'my-ai-memory');
  git(['init', '--bare', bare], root);

  fs.mkdirSync(path.join(memDir, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'profile'), { recursive: true });
  git(['init'], memDir);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], memDir);
  git(['config', 'user.name', '初始作者'], memDir);
  git(['config', 'user.email', 'init@local'], memDir);

  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), 'launchd-repo-id\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({ tools: ['claude-code'], sync: { intervalMinutes: 10 }, skills: { exclude: {} } }),
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '默认中文。\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 概览\n测试。\n', 'utf8');
  writeMemoryReadme(memDir);

  git(['add', '.'], memDir);
  git(['commit', '-m', 'init'], memDir);
  git(['remote', 'add', 'origin', bare], memDir);
  git(['push', '-u', 'origin', 'main'], memDir);

  return { bare, memDir };
}

test('install 注册 macOS launchd 任务（每 10 分钟 + 登录时），doctor 检查同步指标与最近 20 条记录，uninstall 注销任务', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-launchd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home with space');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const { memDir } = setupRepo(root);
  const env = { ...TEST_GIT_ENV, AI_MEMORY_HOME: home };

  const launchctlCalls = [];
  const mockLaunchctl = (args) => {
    launchctlCalls.push(args);
    return { status: 0, stdout: '', stderr: '' };
  };

  // 1. 执行 install（附带 --author-name / --author-email 设置仓库级提交身份）
  const outInstall = createMockStream();
  const codeInstall = runCli(
    ['install', memDir, '--author-name', '独立记忆作者', '--author-email', 'mem@solo.local'],
    {
      env,
      stdout: outInstall,
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
      platform: 'darwin',
      launchctlRunner: mockLaunchctl,
    }
  );
  assert.equal(codeInstall, 0);

  // 验证仓库级 user.name / user.email 已设置
  assert.equal(git(['config', '--local', '--get', 'user.name'], memDir), '独立记忆作者');
  assert.equal(git(['config', '--local', '--get', 'user.email'], memDir), 'mem@solo.local');

  // 验证生成的 plist 内容（Label、RunAtLoad、StartInterval=600、sync 参数与路径转义）
  const plistPath = getLaunchAgentPlistPath(home);
  assert.equal(fs.existsSync(plistPath), true);
  const plistXml = fs.readFileSync(plistPath, 'utf8');
  assert.ok(plistXml.includes(`<string>${LAUNCHD_LABEL}</string>`));
  assert.ok(plistXml.includes('<key>RunAtLoad</key>\n  <true/>'));
  assert.ok(plistXml.includes('<key>StartInterval</key>\n  <integer>600</integer>'));
  assert.ok(plistXml.includes('<string>sync</string>'));

  // 验证 launchctl 调用：install 时执行 unload + load，doctor 时执行 list
  assert.deepEqual(launchctlCalls[0], ['unload', plistPath]);
  assert.deepEqual(launchctlCalls[1], ['load', plistPath]);
  assert.deepEqual(launchctlCalls[2], ['list', LAUNCHD_LABEL]);

  // 2. 写入 23 条同步记录并模拟冲突状态与同步耗时，验证 doctor 展示最近 20 条记录、冲突异常与大小耗时统计
  for (let i = 1; i <= 23; i += 1) {
    appendSyncLog(home, {
      time: `2026-11-28T08:00:${String(i).padStart(2, '0')}.000Z`,
      status: 'ok',
      durationMs: 42 + i,
      files: [`projects/item-${i}.md`],
      message: `历史同步-${i}`,
    });
  }
  const st = readState(home);
  st.sync = {
    conflict: true,
    lastSyncStatus: 'conflict',
    lastSyncDurationMs: 135,
  };
  writeState(home, st);

  const outDoc = createMockStream();
  const codeDoc = runCli(['doctor'], {
    env,
    stdout: outDoc,
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
    platform: 'darwin',
    launchctlRunner: mockLaunchctl,
  });
  assert.equal(codeDoc, 1);
  const docText = outDoc.output();
  assert.ok(docText.includes('[异常] conflict：存在未解决的同步冲突'));
  assert.ok(docText.includes('最近同步用时：135 毫秒'));
  assert.match(docText, /存储统计：记忆库 \d+ 字节，日志 \d+ 字节，备份 \d+ 字节/);
  assert.ok(docText.includes('最近同步记录（共 20 条）：'));
  assert.ok(!docText.includes('历史同步-3 |'));
  assert.ok(docText.includes('历史同步-4'));
  assert.ok(docText.includes('历史同步-23'));

  // 3. 执行 uninstall：调用 launchctl unload 并删除 plist 文件
  launchctlCalls.length = 0;
  const outUninstall = createMockStream();
  const codeUninstall = runCli(['uninstall'], {
    env,
    stdout: outUninstall,
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
    platform: 'darwin',
    launchctlRunner: mockLaunchctl,
  });
  assert.equal(codeUninstall, 0);
  assert.deepEqual(launchctlCalls, [['unload', plistPath]]);
  assert.equal(fs.existsSync(plistPath), false);
  assert.match(outUninstall.output(), /已注销后台同步任务/);
});

test('install 在 GitHub 远程仓库为公开仓库（HTTP 200）时拒绝安装', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-inst-pub-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const { memDir } = setupRepo(root);

  const ghUrl = 'https://github.com/org/public-mem.git';
  git(['remote', 'set-url', 'origin', ghUrl], memDir);

  // 使用本地假 git 包装器拦截 ls-remote 避免真实联网，其余 git 命令照常转发
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const fakeBin = path.join(root, 'fake-bin');
  fs.mkdirSync(fakeBin, { recursive: true });
  const gitWrapper = path.join(fakeBin, 'git');
  fs.writeFileSync(
    gitWrapper,
    `#!/bin/sh\nif [ "$1" = "ls-remote" ]; then\n  printf '0000000000000000000000000000000000000000\\trefs/heads/main\\n'\n  exit 0\nfi\nexec "${realGit}" "$@"\n`,
    'utf8'
  );
  fs.chmodSync(gitWrapper, 0o755);

  const errOut = createMockStream();
  const code = runCli(['install', memDir], {
    env: {
      ...TEST_GIT_ENV,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
      AI_MEMORY_HOME: home,
    },
    stdout: createMockStream(),
    stderr: errOut,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    httpGet: () => ({ statusCode: 200, headers: {} }),
  });

  assert.equal(code, 1);
  assert.match(errOut.output(), /远程仓库是公开仓库，拒绝操作/);
  assert.equal(fs.existsSync(getLaunchAgentPlistPath(home)), false);
});

test('doctor 列出疑似密钥文件与行号，且 CLI sync 支持 --dry-run 与 --allow-large 子命令参数', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-cli-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const { bare, memDir } = setupRepo(root);
  const env = { ...TEST_GIT_ENV, AI_MEMORY_HOME: home };

  assert.equal(
    runCli(['install', memDir], {
      env,
      stdout: createMockStream(),
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
      platform: 'darwin',
    }),
    0
  );

  // 1. 写入疑似密钥，验证 doctor 精确输出文件名与第 2 行行号
  const fakeTok = `ghp_${'X1y2Z3a4B5c6D7e8F9g0H1i2J3k4'}`;
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), `# 概览\ntoken=${fakeTok}\n`, 'utf8');

  const outDocSecret = createMockStream();
  const codeDocSecret = runCli(['doctor'], {
    env,
    stdout: outDocSecret,
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
    platform: 'darwin',
  });
  assert.equal(codeDocSecret, 1);
  assert.match(outDocSecret.output(), /\[异常\] profile\/identity\.md:2：发现疑似密钥/);

  // 2. 修复密钥并写入正常新文件，验证 CLI sync --dry-run 与正式 sync --allow-large
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 概览\n已清理敏感内容。\n', 'utf8');
  const outDry = createMockStream();
  const codeDry = await runCli(['sync', '--dry-run'], {
    env,
    stdout: outDry,
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
  });
  assert.equal(codeDry, 0);
  assert.match(outDry.output(), /待提交文件（1 个）[\s\S]*profile\/identity\.md/);

  const outSync = createMockStream();
  const codeSync = await runCli(['sync', '--allow-large'], {
    env,
    stdout: outSync,
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
  });
  assert.equal(codeSync, 0);
  assert.equal(git(['rev-parse', 'refs/heads/main'], bare), git(['rev-parse', 'HEAD'], memDir));
});
