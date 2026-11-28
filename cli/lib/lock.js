'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getConfigDir } = require('./home');

// 锁文件最长有效时间：5 分钟（毫秒）
const LOCK_STALE_MS = 5 * 60 * 1000;

// 返回同步锁文件路径 ~/.config/ai-memory-kit/sync.lock
function getSyncLockPath(home) {
  return path.join(getConfigDir(home), 'sync.lock');
}

// 检查指定进程号是否仍然存活
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'EPERM') {
      return true;
    }
    return false;
  }
}

// 解析已有锁文件内容；格式非法时返回 null
function readExistingLock(lockPath) {
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    if (
      !raw ||
      !Number.isInteger(raw.pid) ||
      raw.pid <= 0 ||
      typeof raw.startedAt !== 'number' ||
      !Number.isFinite(raw.startedAt)
    ) {
      return null;
    }
    return { pid: raw.pid, startedAt: raw.startedAt };
  } catch {
    return null;
  }
}

// 获取同步文件锁；若已有锁的进程已不存在或超过 5 分钟则视为失效并清除后重新获取
function acquireSyncLock(
  home,
  {
    pid = process.pid,
    now = Date.now(),
    staleMs = LOCK_STALE_MS,
    checkProcessAlive = isProcessAlive,
  } = {}
) {
  const lockPath = getSyncLockPath(home);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const payload = `${JSON.stringify({ pid, startedAt: now })}\n`;

  const makeRelease = () => {
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const current = readExistingLock(lockPath);
      if (current && current.pid === pid && current.startedAt === now) {
        try {
          fs.unlinkSync(lockPath);
        } catch {
          // 锁文件已被清理时忽略
        }
      }
    };
  };

  try {
    fs.writeFileSync(lockPath, payload, { flag: 'wx', encoding: 'utf8' });
    return {
      acquired: true,
      staleCleared: false,
      lockPath,
      release: makeRelease(),
    };
  } catch (err) {
    if (!err || err.code !== 'EEXIST') {
      throw err;
    }
  }

  const holder = readExistingLock(lockPath);
  const isStale =
    !holder || !checkProcessAlive(holder.pid) || now - holder.startedAt > staleMs;

  if (!isStale) {
    return {
      acquired: false,
      staleCleared: false,
      holder,
      lockPath,
      release: () => {},
    };
  }

  try {
    fs.unlinkSync(lockPath);
  } catch {
    // 并发清理时忽略不存在错误
  }

  try {
    fs.writeFileSync(lockPath, payload, { flag: 'wx', encoding: 'utf8' });
    return {
      acquired: true,
      staleCleared: true,
      lockPath,
      release: makeRelease(),
    };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return {
        acquired: false,
        staleCleared: false,
        holder: readExistingLock(lockPath),
        lockPath,
        release: () => {},
      };
    }
    throw err;
  }
}

module.exports = {
  LOCK_STALE_MS,
  getSyncLockPath,
  isProcessAlive,
  acquireSyncLock,
};
