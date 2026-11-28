'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { removeBlock, parseBlock } = require('./block');
const { getLocalConfigPath, createEmptyState, readState, writeState } = require('./state');
const { removeRecordedPermissions } = require('./permissions');
const { unregisterLaunchdJob } = require('./launchd');
const { removeRecordedLinks, removeCreatedEmptyDirs } = require('./links');

// 去掉文件中的入口区块（区块被手改导致格式残缺时，按首尾标记位置或标记行尽量剔除），返回区块外内容
function stripBlockLoose(content) {
  const removed = removeBlock(content);
  if (removed.removed) {
    return removed.content;
  }
  const parsed = parseBlock(content);
  if (!parsed.found) {
    return content;
  }
  if (typeof parsed.startIndex === 'number' && typeof parsed.endIndex === 'number') {
    return content.slice(0, parsed.startIndex) + content.slice(parsed.endIndex);
  }
  return content
    .split('\n')
    .filter(
      (line) =>
        !line.includes('<!-- ai-memory-kit:begin') && !line.includes('<!-- ai-memory-kit:end')
    )
    .join('\n');
}

// 卸载本机安装：恢复已导入文件，移除区块，移除受管目录写权限，删除记录的链接并按 previousTarget 恢复原链接，注销后台同步任务
function runUninstall({
  home,
  platform = process.platform,
  env = process.env,
  launchctlRunner,
}) {
  const state = readState(home);
  const allFiles = new Set([
    ...(state.managedFiles || []),
    ...Object.keys(state.rewritten || {}),
    ...(state.createdFiles || []),
  ]);

  const restoredFromBackup = [];
  const removedBlocks = [];
  const deletedCreatedFiles = [];

  for (const filePath of allFiles) {
    const backupPath = state.rewritten && state.rewritten[filePath];
    if (backupPath && fs.existsSync(backupPath)) {
      // install 改写后文件只含入口区块；区块外的内容都是安装后新增的，恢复备份时追加回去
      const addedAfterInstall = fs.existsSync(filePath)
        ? stripBlockLoose(fs.readFileSync(filePath, 'utf8'))
        : '';
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.copyFileSync(backupPath, filePath);
      if (addedAfterInstall.trim() !== '') {
        const original = fs.readFileSync(filePath, 'utf8');
        const sep = original === '' || original.endsWith('\n') ? '' : '\n';
        const extra = addedAfterInstall.replace(/^\s*\n/, '');
        fs.writeFileSync(
          filePath,
          `${original}${sep}${original === '' ? '' : '\n'}${extra.endsWith('\n') ? extra : `${extra}\n`}`,
          'utf8'
        );
      }
      restoredFromBackup.push(filePath);
      continue;
    }

    if (!fs.existsSync(filePath)) {
      continue;
    }

    const content = fs.readFileSync(filePath, 'utf8');
    const removed = removeBlock(content);

    if (state.createdFiles.includes(filePath) && removed.content.trim() === '') {
      fs.unlinkSync(filePath);
      deletedCreatedFiles.push(filePath);
      continue;
    }

    if (removed.removed) {
      fs.writeFileSync(filePath, removed.content, 'utf8');
      removedBlocks.push(filePath);
    }
  }

  const permRes = removeRecordedPermissions(state.permissions);
  const launchdRes = unregisterLaunchdJob({
    home,
    platform,
    env,
    launchctlRunner,
  });
  const linkRes = removeRecordedLinks(state.links, { platform });
  const dirRes = removeCreatedEmptyDirs(state.createdDirs);
  writeState(home, createEmptyState());

  const localPath = getLocalConfigPath(home);
  if (fs.existsSync(localPath)) {
    fs.unlinkSync(localPath);
  }

  return {
    restoredFromBackup,
    removedBlocks,
    deletedCreatedFiles,
    removedLinks: linkRes.removed,
    restoredLinks: linkRes.restored,
    removedPermissions: permRes.removed,
    removedDirs: dirRes.removed,
    launchdUnregistered: launchdRes.unregistered,
  };
}

module.exports = {
  runUninstall,
};
