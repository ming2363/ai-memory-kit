'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 合并记忆库与框架 skills，同名时以记忆库为准，并过滤排除项
function planToolSkillLinks({ toolId, skillsDir, memorySkills, kitSkills, excludeNames = [] }) {
  const excluded = new Set(excludeNames);
  const merged = new Map();

  for (const item of kitSkills || []) {
    if (!excluded.has(item.name)) {
      merged.set(item.name, {
        tool: toolId,
        name: item.name,
        linkPath: path.join(skillsDir, item.name),
        targetPath: path.resolve(item.dirPath),
        source: 'kit',
      });
    }
  }

  // 记忆库同名项覆盖框架项
  for (const item of memorySkills || []) {
    if (!excluded.has(item.name)) {
      merged.set(item.name, {
        tool: toolId,
        name: item.name,
        linkPath: path.join(skillsDir, item.name),
        targetPath: path.resolve(item.dirPath),
        source: 'memory',
      });
    }
  }

  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// 在指定工具 skills 目录中同步链接，记录被替换同名旧软链接的 previousTarget，检测真实目录冲突并清理下线链接
function applyToolSkillLinks({
  toolId,
  skillsDir,
  desiredLinks,
  previousToolLinks = [],
  platform = process.platform,
}) {
  fs.mkdirSync(skillsDir, { recursive: true });

  const symlinkType = platform === 'win32' ? 'junction' : 'dir';
  const prevLinkMap = new Map(
    (previousToolLinks || []).map((link) => [path.resolve(link.linkPath), link])
  );
  const desiredPaths = new Set(desiredLinks.map((d) => path.resolve(d.linkPath)));
  const removedLinks = [];

  // 清理上次由本框架记录但本次不再需要的符号链接；若其曾替换旧软链接则恢复原目标
  for (const oldLink of previousToolLinks) {
    const resolvedOld = path.resolve(oldLink.linkPath);
    if (!desiredPaths.has(resolvedOld)) {
      const stat = fs.lstatSync(resolvedOld, { throwIfNoEntry: false });
      if (stat && stat.isSymbolicLink()) {
        fs.unlinkSync(resolvedOld);
        removedLinks.push(oldLink.linkPath);
        if (oldLink.previousTarget) {
          fs.symlinkSync(oldLink.previousTarget, oldLink.linkPath, symlinkType);
        }
      }
    }
  }

  const activeLinks = [];
  const conflicts = [];

  for (const item of desiredLinks) {
    const prevRecord = prevLinkMap.get(path.resolve(item.linkPath));
    const stat = fs.lstatSync(item.linkPath, { throwIfNoEntry: false });

    if (stat && !stat.isSymbolicLink()) {
      conflicts.push({
        tool: toolId,
        name: item.name,
        linkPath: item.linkPath,
        targetPath: item.targetPath,
        reason: '已存在同名真实目录或文件',
      });
      continue;
    }

    let previousTarget =
      prevRecord && prevRecord.previousTarget ? prevRecord.previousTarget : undefined;

    if (stat && stat.isSymbolicLink()) {
      const currentRaw = fs.readlinkSync(item.linkPath);
      const currentResolved = path.resolve(path.dirname(item.linkPath), currentRaw);
      if (currentResolved === path.resolve(item.targetPath)) {
        const entry = {
          tool: item.tool,
          name: item.name,
          linkPath: item.linkPath,
          targetPath: item.targetPath,
        };
        if (previousTarget) {
          entry.previousTarget = previousTarget;
        }
        activeLinks.push(entry);
        continue;
      }

      const wasManagedTarget =
        prevRecord && path.resolve(prevRecord.targetPath) === currentResolved;
      if (!previousTarget && !wasManagedTarget) {
        previousTarget = currentResolved;
      }
      fs.unlinkSync(item.linkPath);
    }

    fs.symlinkSync(item.targetPath, item.linkPath, symlinkType);
    const entry = {
      tool: item.tool,
      name: item.name,
      linkPath: item.linkPath,
      targetPath: item.targetPath,
    };
    if (previousTarget) {
      entry.previousTarget = previousTarget;
    }
    activeLinks.push(entry);
  }

  return {
    activeLinks,
    conflicts,
    removedLinks,
  };
}

// 卸载时只删除 state.json 中记录的符号链接；若有 previousTarget 则恢复指向原目标，绝不删除真实目录
function removeRecordedLinks(recordedLinks, { platform = process.platform } = {}) {
  const symlinkType = platform === 'win32' ? 'junction' : 'dir';
  const removed = [];
  const restored = [];
  const skipped = [];

  for (const item of recordedLinks || []) {
    const stat = fs.lstatSync(item.linkPath, { throwIfNoEntry: false });
    if (stat && stat.isSymbolicLink()) {
      fs.unlinkSync(item.linkPath);
      removed.push(item.linkPath);
      if (item.previousTarget) {
        fs.mkdirSync(path.dirname(item.linkPath), { recursive: true });
        fs.symlinkSync(item.previousTarget, item.linkPath, symlinkType);
        restored.push(item.linkPath);
      }
    } else if (!stat && item.previousTarget) {
      fs.mkdirSync(path.dirname(item.linkPath), { recursive: true });
      fs.symlinkSync(item.previousTarget, item.linkPath, symlinkType);
      restored.push(item.linkPath);
    } else {
      skipped.push(item.linkPath);
    }
  }

  return { removed, restored, skipped };
}

module.exports = {
  planToolSkillLinks,
  applyToolSkillLinks,
  removeRecordedLinks,
};
