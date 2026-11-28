'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readState } = require('../cli/lib/state');
const { runInstall } = require('../cli/lib/install');
const { writeMemoryReadme } = require('../cli/lib/readme');
const { FORBIDDEN_GIT_FLAGS, createBoundedRunner, runSync } = require('../cli/lib/sync');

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

// 构建一个本地裸仓库 + 两台模拟电脑（Machine A 与 Machine B）
function setupTwoMachines(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-2mac-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const bareRemote = path.join(root, 'bare-remote.git');
  git(['init', '--bare', bareRemote], root);

  const homeA = path.join(root, 'home-a');
  const homeB = path.join(root, 'home-b');
  const memA = path.join(root, 'mem-a');
  const memB = path.join(root, 'mem-b');
  fs.mkdirSync(path.join(homeA, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(homeB, '.claude'), { recursive: true });

  // 初始化电脑 A 记忆库并推送到裸仓库
  fs.mkdirSync(path.join(memA, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(memA, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(memA, 'projects'), { recursive: true });
  git(['init'], memA);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], memA);
  git(['config', '--local', 'user.name', '电脑A'], memA);
  git(['config', '--local', 'user.email', 'a@private.local'], memA);

  fs.writeFileSync(path.join(memA, '.ai-memory-repo'), 'shared-repo-uuid-777\n', 'utf8');
  fs.writeFileSync(
    path.join(memA, 'memory.config.json'),
    JSON.stringify({ tools: ['claude-code'], sync: { intervalMinutes: 10 }, skills: { exclude: {} } }),
    'utf8'
  );
  fs.writeFileSync(path.join(memA, 'rules', 'shared.md'), '初始共享规则：中文回复。\n', 'utf8');
  fs.writeFileSync(path.join(memA, 'profile', 'identity.md'), '# 身份\n重点：阶段一\n', 'utf8');
  for (let i = 1; i <= 5; i += 1) {
    fs.writeFileSync(path.join(memA, 'projects', `p${i}.md`), `# P${i}\n`, 'utf8');
  }
  writeMemoryReadme(memA);

  git(['add', '.'], memA);
  git(['commit', '-m', 'init memory'], memA);
  git(['remote', 'add', 'origin', bareRemote], memA);
  git(['push', '-u', 'origin', 'main'], memA);

  // 克隆到电脑 B 并单独设置仓库级身份
  git(['clone', bareRemote, memB], root);
  git(['config', '--local', 'user.name', '电脑B'], memB);
  git(['config', '--local', 'user.email', 'b@private.local'], memB);

  const envA = { ...TEST_GIT_ENV, AI_MEMORY_HOME: homeA };
  const envB = { ...TEST_GIT_ENV, AI_MEMORY_HOME: homeB };

  runInstall({ memoryRoot: memA, kitPath: KIT_ROOT, home: homeA, env: envA, platform: 'darwin' });
  runInstall({ memoryRoot: memB, kitPath: KIT_ROOT, home: homeB, env: envB, platform: 'darwin' });

  return { root, bareRemote, homeA, homeB, memA, memB, envA, envB };
}

test('双克隆正常同步、跨机自动重新渲染入口区块，以及全局文件区块丢失后下次 sync 自动恢复', async (t) => {
  const { homeA, homeB, memA, memB, envA, envB } = setupTwoMachines(t);

  // 1. 电脑 A 修改 rules/shared.md 并新增一个 skill，执行 sync 推送
  fs.writeFileSync(path.join(memA, 'rules', 'shared.md'), '更新后规则：严禁擅自提交。\n', 'utf8');
  fs.mkdirSync(path.join(memA, 'skills', 'synced-skill'), { recursive: true });
  fs.writeFileSync(path.join(memA, 'skills', 'synced-skill', 'SKILL.md'), '# Synced\n', 'utf8');

  const syncA = await runSync({ home: homeA, env: envA, kitPath: KIT_ROOT, hostname: 'mac-a' });
  assert.equal(syncA.ok, true);
  assert.equal(syncA.pushed, true);
  assert.match(git(['log', '-1', '--pretty=%an <%ae> | %s'], memA), /^电脑A <a@private\.local> \| 自动同步：mac-a /);

  // 电脑 A 本机的 CLAUDE.md 也已立即更新为新规则
  const claudeFileA = path.join(homeA, '.claude', 'CLAUDE.md');
  assert.ok(fs.readFileSync(claudeFileA, 'utf8').includes('更新后规则：严禁擅自提交。'));

  // 2. 电脑 B 执行 sync：自动拉取电脑 A 的提交，并重新渲染电脑 B 的入口区块和 skills 软链接
  const syncB = await runSync({ home: homeB, env: envB, kitPath: KIT_ROOT, hostname: 'mac-b' });
  assert.equal(syncB.ok, true);
  assert.equal(fs.readFileSync(path.join(memB, 'rules', 'shared.md'), 'utf8'), '更新后规则：严禁擅自提交。\n');

  const claudeFileB = path.join(homeB, '.claude', 'CLAUDE.md');
  assert.ok(fs.readFileSync(claudeFileB, 'utf8').includes('更新后规则：严禁擅自提交。'));
  assert.equal(
    fs.lstatSync(path.join(homeB, '.claude', 'skills', 'synced-skill')).isSymbolicLink(),
    true
  );

  // 3. 模拟其他程序整体重写了电脑 B 的 CLAUDE.md 导致区块消失，下一次 sync 自动重新追加
  fs.writeFileSync(claudeFileB, '# 被外部程序重写后的文件\n', 'utf8');
  const syncBRecover = await runSync({ home: homeB, env: envB, kitPath: KIT_ROOT });
  assert.equal(syncBRecover.ok, true);
  const recoveredText = fs.readFileSync(claudeFileB, 'utf8');
  assert.ok(recoveredText.startsWith('# 被外部程序重写后的文件\n\n<!-- ai-memory-kit:begin'));
  assert.ok(recoveredText.includes('更新后规则：严禁擅自提交。'));
});

test('双克隆同步冲突：执行 rebase --abort 保留本地提交、记录冲突且只通知一次，手动解决后自动恢复', async (t) => {
  const { homeA, homeB, memA, memB, envA, envB } = setupTwoMachines(t);

  // 电脑 A 与电脑 B 同时修改同一行
  fs.writeFileSync(path.join(memA, 'profile', 'identity.md'), '# 身份\n重点：来自电脑A的修改\n', 'utf8');
  fs.writeFileSync(path.join(memB, 'profile', 'identity.md'), '# 身份\n重点：来自电脑B的冲突修改\n', 'utf8');

  const resA = await runSync({ home: homeA, env: envA, kitPath: KIT_ROOT });
  assert.equal(resA.ok, true);

  const notificationsB = [];
  const resB1 = await runSync({
    home: homeB,
    env: envB,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notificationsB.push(args[args.length - 1]),
  });

  // 首次冲突：中止变基、保留本地提交、记录 state.sync.conflict = true、发出 1 次通知
  assert.equal(resB1.ok, false);
  assert.equal(resB1.status, 'conflict');
  assert.equal(notificationsB.length, 1);
  assert.equal(readState(homeB).sync.conflict, true);
  assert.equal(fs.existsSync(path.join(memB, '.git', 'rebase-merge')), false);
  assert.ok(fs.readFileSync(path.join(memB, 'profile', 'identity.md'), 'utf8').includes('来自电脑B的冲突修改'));

  // 冲突未解决前再次运行 sync（即使工作区又有新改动也只重试 pull），不再重复发通知
  const resB2 = await runSync({
    home: homeB,
    env: envB,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notificationsB.push(args[args.length - 1]),
  });
  assert.equal(resB2.ok, false);
  assert.equal(resB2.status, 'conflict');
  assert.equal(notificationsB.length, 1);

  // 用户手动在电脑 B 记忆库中解决冲突并完成 rebase
  try {
    git(['pull', '--rebase', 'origin', 'main'], memB);
  } catch {
    // 预期进入冲突解决态
  }
  fs.writeFileSync(
    path.join(memB, 'profile', 'identity.md'),
    '# 身份\n重点：人工合并电脑A与电脑B\n',
    'utf8'
  );
  writeMemoryReadme(memB);
  git(['add', 'profile/identity.md', 'README.md'], memB);
  execFileSync('git', ['rebase', '--continue'], {
    cwd: memB,
    env: { ...TEST_GIT_ENV, GIT_EDITOR: 'true' },
    stdio: 'ignore',
  });

  // 下一次 sync 自动恢复，清除冲突状态并将合并结果推送至远端
  const resB3 = await runSync({ home: homeB, env: envB, kitPath: KIT_ROOT });
  assert.equal(resB3.ok, true);
  assert.equal(resB3.pushed, true);
  assert.equal(readState(homeB).sync.conflict, false);

  // 电脑 A 拉取确认已收到电脑 B 解决冲突后的内容
  const resAFinal = await runSync({ home: homeA, env: envA, kitPath: KIT_ROOT });
  assert.equal(resAFinal.ok, true);
  assert.ok(
    fs.readFileSync(path.join(memA, 'profile', 'identity.md'), 'utf8').includes('人工合并电脑A与电脑B')
  );
});

test('发现疑似密钥时不提交不推送并记录可疑文件与行号，同时发出单次系统通知', async (t) => {
  const { bareRemote, homeA, memA, envA } = setupTwoMachines(t);
  const remoteShaBefore = git(['rev-parse', 'refs/heads/main'], bareRemote);
  const localShaBefore = git(['rev-parse', 'HEAD'], memA);

  const fakeKey = `sk-proj-${'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6'}`;
  fs.writeFileSync(
    path.join(memA, 'profile', 'identity.md'),
    `# 身份\n正常行\n误写入密钥 ${fakeKey}\n`,
    'utf8'
  );

  const notified = [];
  const res = await runSync({
    home: homeA,
    env: envA,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notified.push(args[args.length - 1]),
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'SECRET_DETECTED');
  assert.equal(notified.length, 1);
  assert.ok(notified[0].includes('profile/identity.md:3'));
  assert.equal(git(['rev-parse', 'HEAD'], memA), localShaBefore);
  assert.equal(git(['rev-parse', 'refs/heads/main'], bareRemote), remoteShaBefore);
  assert.deepEqual(readState(homeA).sync.secretFindings, [
    { file: 'README.md', line: 16, rule: 'api-token' },
    { file: 'profile/identity.md', line: 3, rule: 'api-token' },
  ]);
});

test('离线（网络不可用）时本轮只做本地提交，网络恢复后下一轮自动推送到远程', async (t) => {
  const { root, bareRemote, homeA, memA, envA } = setupTwoMachines(t);
  const backupBare = path.join(root, 'bare-offline-parked.git');

  // 临时移走裸仓库模拟断网离线
  fs.renameSync(bareRemote, backupBare);
  fs.writeFileSync(path.join(memA, 'profile', 'identity.md'), '# 离线期间写入的新记忆\n', 'utf8');

  const offlineRes = await runSync({ home: homeA, env: envA, kitPath: KIT_ROOT });
  assert.equal(offlineRes.ok, true);
  assert.equal(offlineRes.status, 'offline');
  assert.equal(offlineRes.pushed, false);
  assert.deepEqual(offlineRes.committedFiles, ['README.md', 'profile/identity.md']);

  // 本地已生成提交，远端尚无该提交
  const localHead = git(['rev-parse', 'HEAD'], memA);
  const remoteHeadWhileOffline = git(['rev-parse', 'refs/heads/main'], backupBare);
  assert.notEqual(localHead, remoteHeadWhileOffline);

  // 恢复网络（移回裸仓库），即使工作区无任何新文件改动，下一轮 sync 自动把待推提交推上去
  fs.renameSync(backupBare, bareRemote);
  const onlineRes = await runSync({ home: homeA, env: envA, kitPath: KIT_ROOT });
  assert.equal(onlineRes.ok, true);
  assert.equal(onlineRes.pushed, true);
  assert.equal(git(['rev-parse', 'refs/heads/main'], bareRemote), localHead);
});

test('runSync dryRun 不做任何写操作，allowLarge 放行大批量改动，且禁止任何 --force 参数', async (t) => {
  const { bareRemote, homeA, memA, envA } = setupTwoMachines(t);
  const headBefore = git(['rev-parse', 'HEAD'], memA);

  // 1. 禁止 --force 硬性护栏校验
  const runner = createBoundedRunner();
  t.after(() => runner.dispose());
  for (const flag of FORBIDDEN_GIT_FLAGS) {
    await assert.rejects(() => runner.runGit(['push', flag], { cwd: memA }), /禁止使用强制同步参数/);
  }

  // 2. 删除 6 个文件后执行 dryRun（未加 allowLarge 报告未通过，加上后干跑列出 6 个待提交文件但零提交）
  for (let i = 1; i <= 5; i += 1) {
    fs.unlinkSync(path.join(memA, 'projects', `p${i}.md`));
  }
  fs.unlinkSync(path.join(memA, 'profile', 'identity.md'));

  const dryFail = await runSync({ home: homeA, env: envA, kitPath: KIT_ROOT, dryRun: true });
  assert.equal(dryFail.ok, false);
  assert.equal(dryFail.status, 'dry-run');

  const dryOk = await runSync({
    home: homeA,
    env: envA,
    kitPath: KIT_ROOT,
    dryRun: true,
    allowLarge: true,
  });
  assert.equal(dryOk.ok, true);
  assert.equal(dryOk.filesToCommit.length, 6);
  assert.equal(git(['rev-parse', 'HEAD'], memA), headBefore);
  assert.equal(fs.existsSync(path.join(homeA, '.config', 'ai-memory-kit', 'sync.log')), false);

  // 3. 正式执行 allowLarge：成功提交并推送至远端
  const allowRes = await runSync({
    home: homeA,
    env: envA,
    kitPath: KIT_ROOT,
    allowLarge: true,
  });
  assert.equal(allowRes.ok, true);
  assert.notEqual(git(['rev-parse', 'HEAD'], memA), headBefore);
  assert.equal(git(['rev-parse', 'refs/heads/main'], bareRemote), git(['rev-parse', 'HEAD'], memA));
});

test('整次同步超时控制（默认 2 分钟）在超时后终止所有子进程与孙进程并释放锁', async (t) => {
  if (process.platform === 'win32') {
    return;
  }

  const { root, homeA, envA } = setupTwoMachines(t);
  const grandchildPidFile = path.join(root, 'grandchild.pid');
  const fakeGitScript = path.join(root, 'hang-git.sh');

  // 编写挂起假 git：支持预热系统可执行缓存，正式调用时派生后台 sleep 孙进程写入 PID 后挂起
  fs.writeFileSync(
    fakeGitScript,
    [
      '#!/bin/sh',
      'if [ "$1" = "warmup" ]; then exit 0; fi',
      'sleep 30 </dev/null >/dev/null 2>&1 &',
      `echo $! > "${grandchildPidFile}"`,
      'sleep 30',
    ].join('\n'),
    'utf8'
  );
  fs.chmodSync(fakeGitScript, 0o755);
  execFileSync(fakeGitScript, ['warmup']);

  const res = await runSync({
    home: homeA,
    env: envA,
    kitPath: KIT_ROOT,
    timeoutMs: 800,
    gitBin: fakeGitScript,
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 'timeout');
  assert.equal(res.code, 'SYNC_TIMEOUT');

  // 锁文件已释放
  assert.equal(fs.existsSync(path.join(homeA, '.config', 'ai-memory-kit', 'sync.lock')), false);

  // 验证孙进程也已被进程组信号一并终止
  const grandchildPid = Number.parseInt(fs.readFileSync(grandchildPidFile, 'utf8').trim(), 10);
  assert.ok(grandchildPid > 0);
  // 等待内核回收进程表项（最多轮询 100ms）
  let alive = true;
  for (let i = 0; i < 10; i += 1) {
    try {
      process.kill(grandchildPid, 0);
      await new Promise((r) => setTimeout(r, 15));
    } catch {
      alive = false;
      break;
    }
  }
  assert.equal(alive, false, '超时后派生的孙进程必须已被终止');
});

test('GitHub 私有检查限流与缓存端到端联动：无 7 天记录时仅保留本地提交，有 7 天内私有记录时继续推送，且所有 git 调用带 GIT_TERMINAL_PROMPT=0', async (t) => {
  const { root, bareRemote, homeA, memA } = setupTwoMachines(t);
  const { writePrivacyCache } = require('../cli/lib/github-privacy');

  // 将 local.json 与 origin 指向 GitHub 远程地址，并通过包装 git 脚本把 push/pull 转发到本地裸仓库，同时记录环境变量与参数
  const ghUrl = 'https://github.com/acme/private-mem.git';
  git(['remote', 'set-url', 'origin', ghUrl], memA);
  const localPath = path.join(homeA, '.config', 'ai-memory-kit', 'local.json');
  const localCfg = JSON.parse(fs.readFileSync(localPath, 'utf8'));
  localCfg.remoteUrl = ghUrl;
  localCfg.normalizedRemote = 'github.com/acme/private-mem';
  fs.writeFileSync(localPath, JSON.stringify(localCfg, null, 2), 'utf8');

  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const promptLog = path.join(root, 'sync-git-prompts.log');
  const fakeGit = path.join(root, 'git-proxy.sh');
  fs.writeFileSync(
    fakeGit,
    [
      '#!/bin/sh',
      `echo "\${GIT_TERMINAL_PROMPT:-UNSET}:\${LC_ALL:-UNSET}" >> "${promptLog}"`,
      'args=""',
      'if [ "$1" = "pull" ] || [ "$1" = "push" ]; then',
      '  cmd="$1"',
      '  shift',
      '  new_args="$cmd"',
      '  for a in "$@"; do',
      `    if [ "$a" = "${ghUrl}" ]; then`,
      `      new_args="$new_args ${bareRemote}"`,
      '    else',
      '      new_args="$new_args $a"',
      '    fi',
      '  done',
      `  exec "${realGit}" $new_args`,
      'fi',
      `exec "${realGit}" "$@"`,
    ].join('\n'),
    'utf8'
  );
  fs.chmodSync(fakeGit, 0o755);

  const cleanSyncEnv = {
    PATH: process.env.PATH,
    AI_MEMORY_HOME: homeA,
    AI_MEMORY_DISABLE_GITLEAKS: '1',
    LC_ALL: 'zh_CN.UTF-8',
  };

  // 1. 尚无任何缓存时遇到 403 限流：完成本地提交，但不推送（deferred-push）
  const baseNow = 1_700_000_000_000;
  fs.writeFileSync(path.join(memA, 'profile', 'identity.md'), '# 限流场景记忆\n', 'utf8');
  const resDeferred = await runSync({
    home: homeA,
    env: cleanSyncEnv,
    kitPath: KIT_ROOT,
    nowFn: () => baseNow,
    gitBin: fakeGit,
    httpGet: () => ({ statusCode: 403, headers: {} }),
  });
  assert.equal(resDeferred.ok, true);
  assert.equal(resDeferred.status, 'deferred-push');
  assert.equal(resDeferred.pushed, false);
  const localCommitSha = git(['rev-parse', 'HEAD'], memA);
  assert.notEqual(git(['rev-parse', 'refs/heads/main'], bareRemote), localCommitSha);

  // 2. 写入 3 天前（7 天内）的私有检查记录，再次遇到 429 限流：允许继续推送并将积压提交推到远端
  writePrivacyCache(homeA, {
    'acme/private-mem': {
      isPrivate: true,
      checkedAt: baseNow - 3 * 24 * 60 * 60 * 1000,
    },
  });

  const resFallbackPush = await runSync({
    home: homeA,
    env: cleanSyncEnv,
    kitPath: KIT_ROOT,
    nowFn: () => baseNow,
    gitBin: fakeGit,
    httpGet: () => ({ statusCode: 429, headers: {} }),
  });
  assert.equal(resFallbackPush.ok, true);
  assert.equal(resFallbackPush.pushed, true);
  assert.equal(git(['rev-parse', 'refs/heads/main'], bareRemote), localCommitSha);

  // 3. 验证 sync 期间每一次 git 调用均自动注入了 GIT_TERMINAL_PROMPT=0 与 LC_ALL=C
  const prompts = fs.readFileSync(promptLog, 'utf8').trim().split('\n');
  assert.ok(prompts.length > 5);
  assert.ok(prompts.every((v) => v === '0:C'));
});
