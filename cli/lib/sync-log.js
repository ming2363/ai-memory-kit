'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getConfigDir } = require('./home');

// 同步日志单文件上限：1 MB，最多只保留最近 2 份（sync.log 与 sync.log.1）
const MAX_SYNC_LOG_BYTES = 1024 * 1024;
const MAX_SYNC_LOG_FILES = 2;
const RECENT_SYNC_LIMIT = 20;

// 返回主同步日志路径 ~/.config/ai-memory-kit/sync.log
function getSyncLogPath(home) {
  return path.join(getConfigDir(home), 'sync.log');
}

// 按从旧到新顺序返回现存的同步日志文件路径列表
function listSyncLogFiles(home) {
  const configDir = getConfigDir(home);
  if (!fs.existsSync(configDir)) {
    return [];
  }

  const rotated = [];
  for (const entry of fs.readdirSync(configDir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const match = /^sync\.log\.(\d+)$/.exec(entry.name);
    if (match) {
      rotated.push({
        index: Number.parseInt(match[1], 10),
        fullPath: path.join(configDir, entry.name),
      });
    }
  }

  rotated.sort((a, b) => b.index - a.index);
  const files = rotated.map((item) => item.fullPath);

  const mainLog = getSyncLogPath(home);
  if (fs.existsSync(mainLog) && fs.statSync(mainLog).isFile()) {
    files.push(mainLog);
  }
  return files;
}

// 统计所有同步日志文件的总字节数
function getSyncLogsBytes(home) {
  let total = 0;
  for (const filePath of listSyncLogFiles(home)) {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (stat && stat.isFile()) {
      total += stat.size;
    }
  }
  return total;
}

// 执行日志轮转：将 sync.log 移为 sync.log.1，并清理超出 2 份上限的更早日志
function rotateSyncLogIfNeeded(home, incomingBytes, maxBytes = MAX_SYNC_LOG_BYTES) {
  const configDir = getConfigDir(home);
  const mainLog = getSyncLogPath(home);
  if (!fs.existsSync(mainLog)) {
    return;
  }

  const currentSize = fs.statSync(mainLog).size;
  if (currentSize <= maxBytes && (currentSize === 0 || currentSize + incomingBytes <= maxBytes)) {
    return;
  }

  // 清理所有超出保留份数的历史轮转文件（保留主文件 + MAX_SYNC_LOG_FILES - 1 份历史归档，共 2 份）
  for (const entry of fs.readdirSync(configDir, { withFileTypes: true })) {
    if (entry.isFile() && /^sync\.log\.\d+$/.test(entry.name)) {
      fs.unlinkSync(path.join(configDir, entry.name));
    }
  }

  if (MAX_SYNC_LOG_FILES >= 2) {
    fs.renameSync(mainLog, `${mainLog}.1`);
  } else {
    fs.unlinkSync(mainLog);
  }
}

// 追加一条同步日志记录，超过 1 MB 时自动轮转并只保留最近 2 份
function appendSyncLog(home, entry, { maxBytes = MAX_SYNC_LOG_BYTES } = {}) {
  const mainLog = getSyncLogPath(home);
  fs.mkdirSync(path.dirname(mainLog), { recursive: true });

  const normalized = {
    time: entry.time || new Date().toISOString(),
    status: String(entry.status || 'unknown'),
    durationMs: typeof entry.durationMs === 'number' ? Math.max(0, Math.round(entry.durationMs)) : 0,
    files: Array.isArray(entry.files) ? entry.files : [],
    unwhitelisted: Array.isArray(entry.unwhitelisted) ? entry.unwhitelisted : [],
    message: String(entry.message || ''),
  };

  const line = `${JSON.stringify(normalized)}\n`;
  const lineBytes = Buffer.byteLength(line, 'utf8');

  rotateSyncLogIfNeeded(home, lineBytes, maxBytes);
  fs.appendFileSync(mainLog, line, 'utf8');
}

// 读取最近 limit 条同步记录（默认最近 20 次），按时间从旧到新返回
function readRecentSyncLogs(home, limit = RECENT_SYNC_LIMIT) {
  const files = listSyncLogFiles(home);
  if (files.length === 0) {
    return [];
  }

  const records = [];
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const lines = content.split(/\r?\n/).filter((line) => line.trim() !== '');
    for (const line of lines) {
      try {
        records.push(JSON.parse(line));
      } catch {
        records.push({
          time: '',
          status: 'unknown',
          durationMs: 0,
          files: [],
          unwhitelisted: [],
          message: line,
        });
      }
    }
  }

  return records.slice(-limit);
}

module.exports = {
  MAX_SYNC_LOG_BYTES,
  MAX_SYNC_LOG_FILES,
  RECENT_SYNC_LIMIT,
  getSyncLogPath,
  listSyncLogFiles,
  getSyncLogsBytes,
  appendSyncLog,
  readRecentSyncLogs,
};
