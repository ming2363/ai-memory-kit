---
name: memory-bootstrap
description: 首次建档与初始化个人记忆库内容。当用户完成 ai-memory init、import、首次推送和 install 后，需要合并去重三份工具规则、扫描本地项目目录生成项目档案初稿、或通过问答补全 profile/identity.md 时触发。
---

# 首次建档（memory-bootstrap）

在用户执行完 `ai-memory init`、`ai-memory import`、首次推送和 `ai-memory install` 后，协助用户完成记忆库的三项首次建档工作：合并去重全局规则、扫描项目目录生成项目档案初稿、问答补全个人档案。

## 硬性约束

1. **禁止执行任何 git 命令**：全程不得运行任何 `git` 命令（包括在记忆库或被扫描的项目目录中）。读取项目远程仓库标识时，直接用文件读取工具读取项目目录下的 `.git/config` 文件解析 `[remote "origin"]` 的 `url` 字段；若无 `.git/config` 则记为 `local:<目录名>`。
2. **只改记忆库文件**：所有产出均写入记忆库目录下的 `rules/`、`profile/`、`projects/`，不修改被扫描的项目目录，也不修改各工具的全局配置文件。
3. **严格遵守体积与行数限制**：
   - 合并后的 `rules/shared.md` + 任一 `rules/<工具>.md` 渲染进区块后总大小不超过 `8 KB`（8192 字节）；
   - 生成的 `profile/identity.md` 控制在 `80` 行以内。

---

## 第一步：合并三份 `rules/` 去重进入 `rules/shared.md`

1. 读取记忆库中的 `rules/claude-code.md`、`rules/codex.md`、`rules/antigravity.md` 以及 `rules/shared.md`。
2. **比对与提炼通用规则**：
   - 将所有工具都需要遵守的规则（如：默认中文回复与中文注释、方案设计不靠注明兜底、界面文案不写防御性说明、未经明确要求禁止提交或推送 Git、不确定点先找用户确认等）统一合并去重后写入 `rules/shared.md`。
3. **保留工具特有规则**：
   - `rules/claude-code.md` 只保留仅针对 Claude Code 的特有规则；
   - `rules/codex.md` 只保留仅针对 Codex 的特有规则（如 Codex 专属插件或特定工作流限制）；
   - `rules/antigravity.md` 只保留仅针对 Antigravity 的特有规则。
   - 若某个工具的原有规则已全部并入 `rules/shared.md`，将该工具的 `rules/<工具>.md` 清空为仅保留一级标题。
4. 向用户展示合并后的 `rules/shared.md` 与各工具专属文件摘要。

---

## 第二步：扫描指定项目目录生成项目档案初稿

1. 询问用户需要建档的本地项目目录路径列表（若用户已在指令中给出则直接开始）。
2. 对每个项目目录执行**只读文件扫描**（不运行任何 git 命令）：
   - 读取 `.git/config`（若存在）中的 `origin` URL，规范化为 `主机/组织/仓库`（如 `github.com/org/repo`）；若不是 git 仓库或无远程地址，标识为 `local:<目录名>`；
   - 读取根目录及子模块的 `README.md`、`package.json`、`pom.xml`、`go.mod`、`pyproject.toml` 等构建描述文件，识别模块划分与技术栈；
   - 检查项目仓库中存在哪些 `AGENTS.md`、`CLAUDE.md` 或架构设计文档，记录其相对路径与职责；
   - 读取核心入口目录结构与主要业务模块名称。
3. 按 `projects/_template.md` 的 **6 个固定章节**生成 `projects/<仓库名>.md` 初稿：
   - `## 1. 目标与背景`
   - `## 2. 架构`（模块划分与技术选型）
   - `## 3. 核心流程`（用编号步骤描述核心业务流转，必要时附 Mermaid 流程图）
   - `## 4. 关键决策`（注明日期、决定、原因）
   - `## 5. 当前进展与下一步`
   - `## 6. 代码在哪里`（仓库地址及项目内 `AGENTS.md` / `CLAUDE.md` 清单；不复制项目内代码级规范）
4. 在 `projects/_index.md` 表格中同步添加或更新每个项目的条目（名称、一句话说明、仓库标识、状态）。

---

## 第三步：问答补全 `profile/identity.md` 与 `profile/stack-and-tools.md`

1. 先从已导入的 `skills/`、`skills-external.json` 和刚生成的 `projects/` 档案中提取已知的技术栈、常用 skill 和进行中项目列表。
2. 向用户发起简短问答（每次不超过 3 个问题），确认无法从文件中直接读到的信息：
   - 当前职位、所在团队与行业、核心日常职责；
   - 最近 1～3 个月的工作重点；
   - 常用 AI 工具（Claude Code / Codex / Antigravity）在日常工作中的分工偏好。
3. 根据用户回答与已扫描信息写入：
   - `profile/identity.md`：包含 `## 身份与职责`、`## 当前重点`、`## 常用 skill 速览`、`## 进行中的项目` 四个章节，总行数严格控制在 **80 行以内**；
   - `profile/stack-and-tools.md`：包含语言与框架、数据库与中间件、构建与部署环境、常用 AI 工具与分工。
4. 建档完成后，提示用户审阅生成的记忆库文件。改动由后台同步提交；改动文件较多被数量护栏拦下时，提示用户在终端运行一次 `ai-memory sync --allow-large`。
