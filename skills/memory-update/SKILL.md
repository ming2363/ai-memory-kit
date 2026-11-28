---
name: memory-update
description: 写入或整理个人记忆库。当用户说“记一下”“写进记忆库”“更新项目进展”“整理记忆”或 doctor 提示入口区块超过 8 KB、profile/identity.md 超过 80 行时触发。
---

# 记忆写入与整理（memory-update）

定位当前全局规则入口区块中声明的 `记忆库：<绝对路径>`，直接在记忆库目录中读写对应 Markdown 文件。

## 硬性约束

1. **禁止执行任何 git 命令**：不得在记忆库或任何目录中运行 `git add`、`git commit`、`git push`、`git pull`、`git status` 等任何 `git` 命令。所有版本同步由后台任务完成。
2. **禁止修改全局规则文件中的入口区块**：只修改记忆库目录下的文件（`rules/`、`profile/`、`projects/`、`skills-external.json`），不直接修改 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、`~/.gemini/GEMINI.md`。
3. **禁止写入敏感与临时信息**：不写入密码、密钥、Token、私有证书、一次性调试数据，以及可直接从项目源码中读到的细节。
4. **中文与简洁文案**：写入内容一律使用中文，只记录事实、规则和结论，不写预告流程或解释后果的铺垫语句。

---

## 模式一：记一下（增量写入）

当用户说“记一下……”或要求记录某条规则、偏好、职责变化、项目进展时：

1. **判断落盘位置**：
   - 长期行为偏好、语言/编码/方案/Git 规则 → 更新 `rules/shared.md`（若仅针对单一工具则更新 `rules/<工具>.md`）。
   - 职位、团队职责、最近 1～3 个月重点、常用 skill 变化 → 更新 `profile/identity.md`。
   - 语言、框架、数据库、中间件、部署工具或 AI 工具分工变化 → 更新 `profile/stack-and-tools.md`。
   - 既有项目的架构、核心流程、关键决策或当前进展变化 → 更新 `projects/<仓库名>.md` 对应章节，并在状态变化时同步更新 `projects/_index.md`。
   - 新增项目 → 参考 `projects/_template.md` 的 6 个固定章节创建 `projects/<仓库名>.md`，并在 `projects/_index.md` 表格新增一行，同时在 `profile/identity.md` 的“进行中的项目”中补上链接。
2. **合并而非简单堆砌**：写入前先读取目标文件，若已有同类条目则原地更新，避免同一主题在文件首尾出现两条相互矛盾的记录。
3. **单句汇报**：完成写入后，在回复末尾用一句话说明修改了哪个文件、记录了什么内容。

---

## 模式二：整理记忆（压缩、去重与清理）

当用户说“整理记忆”，或 `ai-memory doctor` 提示 `rules/` 渲染区块超出 `8 KB`、`profile/identity.md` 超出 `80` 行时，按以下顺序执行全量整理：

### 第一步：整理 `rules/`（确保渲染后整个入口区块 <= 8 KB / 8192 字节）

1. 读取 `rules/shared.md`、`rules/claude-code.md`、`rules/codex.md`、`rules/antigravity.md`。
2. **提取公共规则**：若同一条规则在两个及以上工具文件中重复出现，将其移入 `rules/shared.md`，从各工具专属文件中删除。
3. **合并重复与删除过时条目**：
   - 同一主题的多条规则合并为一条紧凑列表；
   - 删除已被新规则取代的旧规则；
   - 删除关于“我是谁、做过什么项目”的事实性描述（移入 `profile/` 或 `projects/`，`rules/` 只保留 AI 行为要求）。
4. **校验体积**：核对 `rules/shared.md` 与任一 `rules/<工具>.md` 加上入口区块固定头尾后的总字节数不超过 `8192` 字节（UTF-8）。

### 第二步：整理 `profile/identity.md` 与 `profile/stack-and-tools.md`（确保 `identity.md` <= 80 行）

1. 读取 `profile/identity.md` 与 `profile/stack-and-tools.md`。
2. **检查四个固定章节**：`## 身份与职责`、`## 当前重点`、`## 常用 skill 速览`、`## 进行中的项目`。
3. **清理与精简**：
   - 将已完成超过 3 个月的历史重点从“当前重点”移除（相关细节归档至对应项目的 `projects/<仓库名>.md`）；
   - 将状态已变为“已结束”的项目从 `identity.md` 的“进行中的项目”移除（保留在 `projects/_index.md` 中并标为“已结束”）；
   - 每个常用 skill 严格压缩为一行（名称 + 触发场景），每个进行中项目严格压缩为一行（Markdown 链接 + 一句话说明）；
   - 将具体的框架版本号、中间件清单移入 `profile/stack-and-tools.md`，确保 `profile/identity.md` 总行数控制在 **80 行以内**。

### 第三步：整理 `projects/_index.md` 与 `projects/<仓库名>.md`

1. 核对 `projects/_index.md` 中的每一行是否与 `projects/<仓库名>.md` 文件一一对应。
2. 对每个项目档案检查 6 个固定章节（`1. 目标与背景`、`2. 架构`、`3. 核心流程`、`4. 关键决策`、`5. 当前进展与下一步`、`6. 代码在哪里`）：
   - 合并“当前进展与下一步”中已经完成的零散小项为里程碑条目；
   - 清理重复的关键决策记录，保留 `日期 + 决定 + 原因` 格式。
3. 整理完成后，输出各文件的行数与字节数统计结果。
