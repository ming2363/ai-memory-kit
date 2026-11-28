'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// gitleaks JSON 报告最大缓冲：10 MB
const GITLEAKS_MAX_BUFFER = 10 * 1024 * 1024;

// 内置疑似密钥检测规则（无 gitleaks 时启用，只报告文件路径、行号与规则标识，绝不记录密钥明文）
const BUILTIN_SECRET_RULES = [
  {
    id: 'private-key',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    id: 'github-token',
    regex: /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
  },
  {
    id: 'api-token',
    regex: /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
  },
  {
    id: 'password-assignment',
    regex: /(?:^|[\s,;])(?:password|passwd|pwd|api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*['"]?(?!<[^>]+>)(?!\$\{?[A-Za-z0-9_]+\}?\b)[^\s'"<>]{6,}/i,
  },
];

// 判断 Buffer 前 8192 字节是否含 NUL 字节（二进制文件特征）
function hasNullByte(buf) {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

// 使用内置规则逐行扫描单个文本内容，返回行号与规则 ID
function scanTextWithBuiltinRules(content, relativeFile) {
  const findings = [];
  const lines = String(content).split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i];
    for (const rule of BUILTIN_SECRET_RULES) {
      if (rule.regex.test(lineText)) {
        findings.push({
          file: relativeFile,
          line: i + 1,
          rule: rule.id,
        });
        break;
      }
    }
  }

  return findings;
}

// 默认外部命令执行器（用于探测与调用本机 gitleaks，设置 10 MB maxBuffer 防止大输出溢出）
function defaultGitleaksExec(args, { env = process.env, cwd } = {}) {
  const res = spawnSync('gitleaks', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30000,
    maxBuffer: GITLEAKS_MAX_BUFFER,
  });
  return {
    status: res.error ? -1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

// 检测当前环境是否装有可用的 gitleaks
function isGitleaksAvailable({ env = process.env, gitleaksExec = defaultGitleaksExec } = {}) {
  if (env && env.AI_MEMORY_DISABLE_GITLEAKS === '1') {
    return false;
  }
  try {
    const res = gitleaksExec(['version'], { env });
    return res && res.status === 0;
  } catch {
    return false;
  }
}

// 扫描记忆库工作区中指定的相对路径文件（不创建任何临时目录，装有 gitleaks 时只扫描待提交文件，否则用内置规则）
function scanFilesForSecrets({
  memoryRoot,
  relativeFiles,
  env = process.env,
  gitleaksExec = defaultGitleaksExec,
} = {}) {
  const normalizedSet = new Set(
    (relativeFiles || []).map((rel) => rel.split(path.sep).join('/').replace(/^\.\//, ''))
  );
  const useGitleaks = isGitleaksAvailable({ env, gitleaksExec });

  if (normalizedSet.size === 0) {
    return {
      scanner: useGitleaks ? 'gitleaks' : 'builtin',
      findings: [],
    };
  }

  if (useGitleaks) {
    const findings = [];
    for (const relPosix of [...normalizedSet].sort()) {
      const fullPath = path.join(memoryRoot, ...relPosix.split('/'));
      const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!stat || !stat.isFile()) {
        continue;
      }

      const res = gitleaksExec(
        [
          'detect',
          '--no-git',
          '--source',
          fullPath,
          '--report-format',
          'json',
          '--report-path',
          '-',
          '--exit-code',
          '1',
        ],
        { env, cwd: memoryRoot }
      );

      if (res.status === 0) {
        continue;
      }

      let parsed = [];
      try {
        parsed = JSON.parse((res.stdout || '').trim() || '[]');
      } catch {
        throw new Error(`gitleaks 执行失败：${(res.stderr || '').trim() || `退出码 ${res.status}`}`);
      }

      for (const item of Array.isArray(parsed) ? parsed : []) {
        findings.push({
          file: relPosix,
          line: Number.isInteger(item.StartLine) && item.StartLine > 0 ? item.StartLine : 1,
          rule: String(item.RuleID || 'gitleaks'),
        });
      }
    }

    findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    return { scanner: 'gitleaks', findings };
  }

  const findings = [];
  for (const relPosix of [...normalizedSet].sort()) {
    const fullPath = path.join(memoryRoot, ...relPosix.split('/'));
    const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) {
      continue;
    }
    const buf = fs.readFileSync(fullPath);
    if (hasNullByte(buf)) {
      continue;
    }
    findings.push(...scanTextWithBuiltinRules(buf.toString('utf8'), relPosix));
  }

  return { scanner: 'builtin', findings };
}

module.exports = {
  GITLEAKS_MAX_BUFFER,
  BUILTIN_SECRET_RULES,
  scanTextWithBuiltinRules,
  defaultGitleaksExec,
  isGitleaksAvailable,
  scanFilesForSecrets,
};
