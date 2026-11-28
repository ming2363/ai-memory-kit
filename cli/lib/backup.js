'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getConfigDir } = require('./home');

const MAX_BACKUPS_PER_FILE = 10;
let sequenceCounter = 0;

// 返回备份目录 ~/.config/ai-memory-kit/backups
function getBackupsDir(home) {
  return path.join(getConfigDir(home), 'backups');
}

// 返回已导入全局文件首次改写前的原始备份目录 ~/.config/ai-memory-kit/backups/original
function getOriginalBackupsDir(home) {
  return path.join(getBackupsDir(home), 'original');
}

// 根据全局文件绝对路径生成唯一且可读的备份文件名前缀
function getFileBackupPrefix(filePath) {
  const resolved = path.resolve(filePath);
  const safeBase = path.basename(resolved).replace(/[^a-zA-Z0-9._-]/g, '_');
  const shortHash = crypto.createHash('sha1').update(resolved, 'utf8').digest('hex').slice(0, 8);
  return `${safeBase}__${shortHash}`;
}

// 按从旧到新顺序返回指定全局文件的所有普通轮转备份路径（不含 original/ 子目录）
function listBackupsForFile(filePath, home) {
  const backupsDir = getBackupsDir(home);
  if (!fs.existsSync(backupsDir)) {
    return [];
  }

  const prefix = `${getFileBackupPrefix(filePath)}.`;
  return fs
    .readdirSync(backupsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith('.bak'))
    .map((entry) => entry.name)
    .sort()
    .map((name) => path.join(backupsDir, name));
}

// 备份指定文件，保留最近 10 份普通备份；若最新一份普通备份与当前文件内容完全相同则直接复用不新建
function backupFile(filePath, home) {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const existingBackups = listBackupsForFile(filePath, home);
  if (existingBackups.length > 0) {
    const latestBackup = existingBackups[existingBackups.length - 1];
    const currentBuf = fs.readFileSync(filePath);
    const latestBuf = fs.readFileSync(latestBackup);
    if (currentBuf.equals(latestBuf)) {
      return latestBackup;
    }
  }

  const backupsDir = getBackupsDir(home);
  fs.mkdirSync(backupsDir, { recursive: true });

  sequenceCounter = (sequenceCounter + 1) % 100000;
  const ts = String(Date.now()).padStart(13, '0');
  const seq = String(sequenceCounter).padStart(5, '0');
  const prefix = getFileBackupPrefix(filePath);
  const destPath = path.join(backupsDir, `${prefix}.${ts}-${seq}.bak`);

  fs.copyFileSync(filePath, destPath);

  const allBackups = listBackupsForFile(filePath, home);
  if (allBackups.length > MAX_BACKUPS_PER_FILE) {
    const toRemove = allBackups.slice(0, allBackups.length - MAX_BACKUPS_PER_FILE);
    for (const oldPath of toRemove) {
      fs.unlinkSync(oldPath);
    }
  }

  return destPath;
}

// 将已导入全局文件首次改写前的原文备份至独立目录 backups/original/，不参与 10 份轮转
function backupOriginalFile(filePath, home) {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  const originalDir = getOriginalBackupsDir(home);
  fs.mkdirSync(originalDir, { recursive: true });

  const prefix = getFileBackupPrefix(filePath);
  const destPath = path.join(originalDir, `${prefix}.orig.bak`);
  fs.copyFileSync(filePath, destPath);
  return destPath;
}

module.exports = {
  MAX_BACKUPS_PER_FILE,
  getBackupsDir,
  getOriginalBackupsDir,
  getFileBackupPrefix,
  backupFile,
  backupOriginalFile,
  listBackupsForFile,
};
