'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { removeBlock } = require('./block');
const { getLocalConfigPath, createEmptyState, readState, writeState } = require('./state');
const { removeRecordedPermissions } = require('./permissions');
const { unregisterLaunchdJob } = require('./launchd');
const { removeRecordedLinks } = require('./links');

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
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.copyFileSync(backupPath, filePath);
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
    launchdUnregistered: launchdRes.unregistered,
  };
}

module.exports = {
  runUninstall,
};
