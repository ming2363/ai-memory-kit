'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  LOCK_STALE_MS,
  getSyncLockPath,
  acquireSyncLock,
} = require('../cli/lib/lock');
const {
  MAX_SYNC_LOG_BYTES,
  listSyncLogFiles,
  getSyncLogsBytes,
  appendSyncLog,
  readRecentSyncLogs,
} = require('../cli/lib/sync-log');
const {
  notifyIssueOnce,
  clearIssueNotification,
} = require('../cli/lib/notify');
const { readState } = require('../cli/lib/state');

test('acquireSyncLock 互斥防重入，并在持锁进程已退出或超过 5 分钟时清除失效锁', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-lock-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const baseNow = 1_700_000_000_000;

  // 1. 首次成功加锁，同一时刻另一进程尝试加锁失败
  const lock1 = acquireSyncLock(home, {
    pid: 1001,
    now: baseNow,
    checkProcessAlive: () => true,
  });
  assert.equal(lock1.acquired, true);
  assert.equal(fs.existsSync(getSyncLockPath(home)), true);

  const lockBlocked = acquireSyncLock(home, {
    pid: 1002,
    now: baseNow + 10_000,
    checkProcessAlive: () => true,
  });
  assert.equal(lockBlocked.acquired, false);
  assert.equal(lockBlocked.holder.pid, 1001);

  // 2. 持锁进程已不存在：视为失效并清除后成功获取
  const lockAfterCrash = acquireSyncLock(home, {
    pid: 1003,
    now: baseNow + 20_000,
    checkProcessAlive: (pid) => pid !== 1001,
  });
  assert.equal(lockAfterCrash.acquired, true);
  assert.equal(lockAfterCrash.staleCleared, true);

  // 旧锁对象的 release 不会误删新进程持有的锁
  lock1.release();
  assert.equal(fs.existsSync(getSyncLockPath(home)), true);

  // 3. 持锁进程虽存活，但已超过 5 分钟（LOCK_STALE_MS = 300000ms）：视为失效并接管
  const lockAfter5Min = acquireSyncLock(home, {
    pid: 1004,
    now: baseNow + 20_000 + LOCK_STALE_MS + 1,
    checkProcessAlive: () => true,
  });
  assert.equal(lockAfter5Min.acquired, true);
  assert.equal(lockAfter5Min.staleCleared, true);

  lockAfter5Min.release();
  assert.equal(fs.existsSync(getSyncLockPath(home)), false);
});

test('sync.log 超过 1 MB 时轮转并只保留最近 2 份，readRecentSyncLogs 返回最近 20 条记录', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-log-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  assert.equal(MAX_SYNC_LOG_BYTES, 1024 * 1024);

  // 构造约 400 KB 的大消息，连续写入 6 次触发多次超过 1 MB 的轮转
  const padding = 'x'.repeat(400 * 1024);
  for (let i = 1; i <= 6; i += 1) {
    appendSyncLog(home, {
      time: `2026-11-28T00:00:0${i}.000Z`,
      status: 'ok',
      durationMs: i * 10,
      files: [`profile/part-${i}.md`],
      message: `批次-${i}-${padding}`,
    });
  }

  const logFiles = listSyncLogFiles(home);
  assert.equal(logFiles.length, 2);
  assert.equal(path.basename(logFiles[0]), 'sync.log.1');
  assert.equal(path.basename(logFiles[1]), 'sync.log');
  assert.ok(getSyncLogsBytes(home) > 0);
  assert.ok(getSyncLogsBytes(home) <= MAX_SYNC_LOG_BYTES * 2);

  // 再连续写入 25 条短记录，验证读取最近 20 条的顺序与截断
  for (let i = 1; i <= 25; i += 1) {
    appendSyncLog(home, {
      time: `2026-11-28T01:00:${String(i).padStart(2, '0')}.000Z`,
      status: 'ok',
      durationMs: i,
      files: [`projects/p-${i}.md`],
      message: `同步记录-${i}`,
    });
  }

  const recent20 = readRecentSyncLogs(home);
  assert.equal(recent20.length, 20);
  assert.equal(recent20[0].message, '同步记录-6');
  assert.equal(recent20[19].message, '同步记录-25');
});

test('notifyIssueOnce 通过 osascript 发送通知，同一问题只通知一次，解决清除后可再次通知', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-notify-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const calls = [];
  const mockOsascript = (args) => {
    calls.push(args);
  };

  // 第 1 次出现冲突：触发 osascript 调用
  const r1 = notifyIssueOnce({
    home,
    issueKey: 'sync:rebase_conflict',
    message: '同步冲突：含特殊符号 "引号" 的提示',
    platform: 'darwin',
    env: { AI_MEMORY_HOME: home },
    osascriptRunner: mockOsascript,
  });
  assert.equal(r1.notified, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][calls[0].length - 1], '同步冲突：含特殊符号 "引号" 的提示');
  assert.equal(readState(home).sync.notifiedIssueKey, 'sync:rebase_conflict');

  // 第 2 次仍是同一问题：抑制重复通知
  const r2 = notifyIssueOnce({
    home,
    issueKey: 'sync:rebase_conflict',
    message: '同步冲突：含特殊符号 "引号" 的提示',
    platform: 'darwin',
    env: { AI_MEMORY_HOME: home },
    osascriptRunner: mockOsascript,
  });
  assert.equal(r2.notified, false);
  assert.equal(r2.suppressed, true);
  assert.equal(calls.length, 1);

  // 问题解决后清除标记，再次出现时重新通知
  clearIssueNotification(home);
  const r3 = notifyIssueOnce({
    home,
    issueKey: 'sync:rebase_conflict',
    message: '同步冲突再次出现',
    platform: 'darwin',
    env: { AI_MEMORY_HOME: home },
    osascriptRunner: mockOsascript,
  });
  assert.equal(r3.notified, true);
  assert.equal(calls.length, 2);
});
