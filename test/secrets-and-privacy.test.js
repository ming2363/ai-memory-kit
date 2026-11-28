'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { GITLEAKS_MAX_BUFFER, scanFilesForSecrets } = require('../cli/lib/secrets');
const {
  PRIVACY_CACHE_TTL_MS,
  PRIVACY_FALLBACK_TTL_MS,
  checkGitHubRepoPrivacy,
} = require('../cli/lib/github-privacy');

test('scanFilesForSecrets 无 gitleaks 时回退内置规则，装有 gitleaks 时只扫描待提交文件且设置 10 MB maxBuffer', (t) => {
  const memDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-secrets-'));
  t.after(() => fs.rmSync(memDir, { recursive: true, force: true }));

  assert.equal(GITLEAKS_MAX_BUFFER, 10 * 1024 * 1024);

  fs.mkdirSync(path.join(memDir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'projects'), { recursive: true });

  // 拼接构造测试用假凭据样本，避免字面量硬编码真实格式
  const fakeGhToken = `ghp_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'}`;
  const fakePrivateKeyHeader = `-----BEGIN ${'OPENSSH'} PRIVATE KEY-----`;

  fs.writeFileSync(
    path.join(memDir, 'profile', 'identity.md'),
    `# 个人档案\n正常说明文字\n测试令牌 ${fakeGhToken}\n密码示例 password=<占位符不触发>\n真实赋值 password=MyTestPass9988\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(memDir, 'projects', 'demo.md'),
    `# 项目\n${fakePrivateKeyHeader}\n`,
    'utf8'
  );

  // 1. 模拟本机无 gitleaks：使用内置规则扫描
  const builtinRes = scanFilesForSecrets({
    memoryRoot: memDir,
    relativeFiles: ['profile/identity.md', 'projects/demo.md'],
    gitleaksExec: () => ({ status: -1, stdout: '', stderr: 'not found' }),
  });
  assert.equal(builtinRes.scanner, 'builtin');
  assert.deepEqual(builtinRes.findings, [
    { file: 'profile/identity.md', line: 3, rule: 'github-token' },
    { file: 'profile/identity.md', line: 5, rule: 'password-assignment' },
    { file: 'projects/demo.md', line: 2, rule: 'private-key' },
  ]);

  // 2. 模拟本机装有 gitleaks：验证 --source 精确传入本轮待提交文件的绝对路径，不扫整个 memoryRoot
  const gitleaksCalls = [];
  const gitleaksRes = scanFilesForSecrets({
    memoryRoot: memDir,
    relativeFiles: ['profile/identity.md'],
    gitleaksExec: (args) => {
      gitleaksCalls.push(args);
      if (args[0] === 'version') {
        return { status: 0, stdout: 'v8.18.4\n', stderr: '' };
      }
      return {
        status: 1,
        stdout: JSON.stringify([
          { File: 'identity.md', StartLine: 3, RuleID: 'github-pat', Secret: 'REDACTED' },
        ]),
        stderr: '',
      };
    },
  });

  assert.equal(gitleaksRes.scanner, 'gitleaks');
  assert.equal(gitleaksCalls.length, 2);
  assert.ok(gitleaksCalls[1].includes('--no-git'));
  const sourceIdx = gitleaksCalls[1].indexOf('--source');
  assert.equal(gitleaksCalls[1][sourceIdx + 1], path.join(memDir, 'profile', 'identity.md'));
  assert.deepEqual(gitleaksRes.findings, [
    { file: 'profile/identity.md', line: 3, rule: 'github-pat' },
  ]);

  // 3. 在 POSIX 环境下验证 defaultGitleaksExec 的 10 MB maxBuffer 能够承载超过 1 MB 的大 JSON 输出而不溢出
  if (process.platform !== 'win32') {
    const fakeBin = path.join(memDir, 'fake-bin');
    fs.mkdirSync(fakeBin, { recursive: true });
    const fakeGitleaks = path.join(fakeBin, 'gitleaks');
    fs.writeFileSync(
      fakeGitleaks,
      [
        '#!/usr/bin/env node',
        'if (process.argv[2] === "version") { console.log("v8.18.4"); process.exit(0); }',
        'const pad = "x".repeat(1500 * 1024);',
        'process.stdout.write(JSON.stringify([{ File: "identity.md", StartLine: 5, RuleID: "big-output-rule", Description: pad }]));',
        'process.exitCode = 1;',
      ].join('\n'),
      'utf8'
    );
    fs.chmodSync(fakeGitleaks, 0o755);

    const largeRes = scanFilesForSecrets({
      memoryRoot: memDir,
      relativeFiles: ['profile/identity.md'],
      env: { ...process.env, PATH: `${fakeBin}${path.delimiter}${process.env.PATH}` },
    });
    assert.equal(largeRes.scanner, 'gitleaks');
    assert.deepEqual(largeRes.findings, [
      { file: 'profile/identity.md', line: 5, rule: 'big-output-rule' },
    ]);
  }
});

test('checkGitHubRepoPrivacy 处理非 GitHub 跳过、200 公开拒绝、404 私有 24h 缓存与限流 7 天回退', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-privacy-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  assert.equal(PRIVACY_CACHE_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(PRIVACY_FALLBACK_TTL_MS, 7 * 24 * 60 * 60 * 1000);

  // 1. 非 GitHub 地址直接跳过，不请求网络
  let httpCalls = 0;
  const nonGh = checkGitHubRepoPrivacy({
    remoteUrl: '/tmp/local-bare.git',
    home,
    httpGet: () => {
      httpCalls += 1;
      return { statusCode: 200 };
    },
  });
  assert.equal(nonGh.allowed, true);
  assert.equal(nonGh.status, 'skipped');
  assert.equal(httpCalls, 0);

  // 2. GitHub 返回 200（公开仓库）：拒绝操作
  const t0 = 1_700_000_000_000;
  const pubRes = checkGitHubRepoPrivacy({
    remoteUrl: 'git@github.com:acme/public-mem.git',
    home,
    now: t0,
    httpGet: () => {
      httpCalls += 1;
      return { statusCode: 200 };
    },
  });
  assert.equal(pubRes.allowed, false);
  assert.equal(pubRes.status, 'public');
  assert.equal(httpCalls, 1);

  // 3. GitHub 返回 404（私有仓库）：通过并缓存 24 小时，24 小时内再次检查不发 HTTP 请求
  const privUrl = 'https://github.com/acme/private-mem.git';
  const priv1 = checkGitHubRepoPrivacy({
    remoteUrl: privUrl,
    home,
    now: t0,
    httpGet: () => {
      httpCalls += 1;
      return { statusCode: 404 };
    },
  });
  assert.equal(priv1.allowed, true);
  assert.equal(priv1.status, 'private');
  assert.equal(httpCalls, 2);

  const privCached = checkGitHubRepoPrivacy({
    remoteUrl: privUrl,
    home,
    now: t0 + PRIVACY_CACHE_TTL_MS - 1000,
    httpGet: () => {
      httpCalls += 1;
      return { statusCode: 200 };
    },
  });
  assert.equal(privCached.allowed, true);
  assert.equal(privCached.status, 'cached-private');
  assert.equal(httpCalls, 2);

  // 4. 超过 24 小时但仍在 7 天内，遇到 403 限流或网络异常：允许继续推送
  const rateLimitedWithin7d = checkGitHubRepoPrivacy({
    remoteUrl: privUrl,
    home,
    mode: 'sync',
    now: t0 + 2 * 24 * 60 * 60 * 1000,
    httpGet: () => {
      httpCalls += 1;
      return { statusCode: 403, headers: { 'x-ratelimit-remaining': '0' } };
    },
  });
  assert.equal(rateLimitedWithin7d.allowed, true);
  assert.equal(rateLimitedWithin7d.status, 'fallback-private');
  assert.equal(httpCalls, 3);

  // 5. 超过 7 天后遇到网络错误或限流：拒绝推送（只保留本地提交）
  const expiredOver7d = checkGitHubRepoPrivacy({
    remoteUrl: privUrl,
    home,
    mode: 'sync',
    now: t0 + PRIVACY_FALLBACK_TTL_MS + 1000,
    httpGet: () => {
      throw new Error('connect ETIMEDOUT');
    },
  });
  assert.equal(expiredOver7d.allowed, false);
  assert.equal(expiredOver7d.status, 'unverified');
});
