'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { getConfigDir } = require('./home');
const { normalizeRemoteUrl } = require('./memory');

// 私有仓库检查结果缓存 24 小时；被限流或网络异常时 7 天内的私有记录允许继续推送
const PRIVACY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PRIVACY_FALLBACK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// 返回 GitHub 私有检查缓存文件路径 ~/.config/ai-memory-kit/privacy-cache.json
function getPrivacyCachePath(home) {
  return path.join(getConfigDir(home), 'privacy-cache.json');
}

// 从远程地址解析 GitHub 组织与仓库名；非 GitHub 地址返回 null
function parseGitHubRepo(remoteUrl) {
  const normalized = normalizeRemoteUrl(remoteUrl);
  const match = /^github\.com\/([^/]+)\/([^/]+)$/i.exec(normalized);
  if (!match) {
    return null;
  }
  const owner = match[1];
  const repo = match[2];
  const slug = `${owner}/${repo}`;
  return {
    owner,
    repo,
    slug,
    apiUrl: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
  };
}

// 读取缓存字典
function readPrivacyCache(home) {
  const cachePath = getPrivacyCachePath(home);
  if (!fs.existsSync(cachePath)) {
    return {};
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// 写入缓存字典
function writePrivacyCache(home, cache) {
  const cachePath = getPrivacyCachePath(home);
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

// 默认无凭证 HTTPS GET 请求（仅在真实生产环境调用；AI_MEMORY_HOME 测试环境未传替身时直接阻断外网访问）
function defaultHttpGet(url, { env = process.env, timeoutMs = 10000 } = {}) {
  if (env && typeof env.AI_MEMORY_HOME === 'string' && env.AI_MEMORY_HOME.trim() !== '') {
    throw new Error('测试环境已拦截真实网络请求，请注入 httpGet 替身');
  }

  const inlineScript = [
    'const https = require("node:https");',
    'const target = process.argv[1];',
    'const req = https.get(target, {',
    '  headers: { "User-Agent": "ai-memory-kit", "Accept": "application/vnd.github+json" },',
    '  timeout: 9000,',
    '}, (res) => {',
    '  res.resume();',
    '  res.on("end", () => {',
    '    process.stdout.write(JSON.stringify({ statusCode: res.statusCode || 0, headers: res.headers || {} }));',
    '  });',
    '});',
    'req.on("timeout", () => { req.destroy(new Error("HTTP timeout")); });',
    'req.on("error", (err) => { process.stderr.write(err.message); process.exit(2); });',
  ].join('\n');

  const out = execFileSync(process.execPath, ['-e', inlineScript, url], {
    timeout: timeoutMs,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out);
}

// 检查远程仓库是否为 GitHub 私有仓库（200 为公开拒绝，404 为私有通过）
function checkGitHubRepoPrivacy({
  remoteUrl,
  home,
  mode = 'sync',
  now = Date.now(),
  env = process.env,
  httpGet = defaultHttpGet,
  persistCache = true,
} = {}) {
  const parsed = parseGitHubRepo(remoteUrl);
  if (!parsed) {
    return {
      allowed: true,
      status: 'skipped',
      message: '非 GitHub 远程仓库，跳过私有仓库检查',
    };
  }

  const cache = readPrivacyCache(home);
  const cached = cache[parsed.slug];

  if (
    cached &&
    cached.isPrivate === true &&
    typeof cached.checkedAt === 'number' &&
    now - cached.checkedAt >= 0 &&
    now - cached.checkedAt <= PRIVACY_CACHE_TTL_MS
  ) {
    return {
      allowed: true,
      status: 'cached-private',
      slug: parsed.slug,
      message: `命中 24 小时内私有仓库检查缓存：github.com/${parsed.slug}`,
    };
  }

  let response;
  try {
    response = httpGet(parsed.apiUrl, { env });
  } catch (err) {
    return handleUnverifiedFallback({
      parsed,
      cached,
      mode,
      now,
      reason: `网络请求失败（${err.message}）`,
    });
  }

  const statusCode = response && typeof response.statusCode === 'number' ? response.statusCode : 0;

  if (statusCode === 404) {
    if (persistCache) {
      cache[parsed.slug] = { isPrivate: true, checkedAt: now };
      writePrivacyCache(home, cache);
    }
    return {
      allowed: true,
      status: 'private',
      slug: parsed.slug,
      message: `GitHub 仓库已确认为私有：github.com/${parsed.slug}`,
    };
  }

  if (statusCode === 200) {
    if (persistCache) {
      cache[parsed.slug] = { isPrivate: false, checkedAt: now };
      writePrivacyCache(home, cache);
    }
    return {
      allowed: false,
      status: 'public',
      slug: parsed.slug,
      message: `远程仓库是公开仓库，拒绝操作：github.com/${parsed.slug}`,
    };
  }

  return handleUnverifiedFallback({
    parsed,
    cached,
    mode,
    now,
    reason: `接口返回状态码 ${statusCode}`,
  });
}

// 处理限流（403/429）或网络错误：7 天内确认为私有时允许继续推送，否则拒绝推送并保留本地提交
function handleUnverifiedFallback({ parsed, cached, mode, now, reason }) {
  if (
    mode === 'sync' &&
    cached &&
    cached.isPrivate === true &&
    typeof cached.checkedAt === 'number' &&
    now - cached.checkedAt >= 0 &&
    now - cached.checkedAt <= PRIVACY_FALLBACK_TTL_MS
  ) {
    return {
      allowed: true,
      status: 'fallback-private',
      slug: parsed.slug,
      message: `无法实时确认私有状态（${reason}），命中 7 天内私有检查记录，继续推送`,
    };
  }

  return {
    allowed: false,
    status: 'unverified',
    slug: parsed.slug,
    message: `无法确认 GitHub 仓库是否为私有（${reason}）`,
  };
}

module.exports = {
  PRIVACY_CACHE_TTL_MS,
  PRIVACY_FALLBACK_TTL_MS,
  getPrivacyCachePath,
  parseGitHubRepo,
  readPrivacyCache,
  writePrivacyCache,
  checkGitHubRepoPrivacy,
};
