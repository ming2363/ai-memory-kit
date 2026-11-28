# 跨 AI、跨电脑的个人记忆库：方法论与技术规范

本文档定义 `ai-memory-kit` 的对外通用方法论，涵盖**私有记忆库结构与编写规范**、**多工具适配机制**以及**首次建档、新电脑安装、日常读写、后台同步与卸载**的完整生命周期。

---

## 1. 私有记忆库结构与编写规范

框架仓库（`ai-memory-kit`）与个人记忆库仓库（`my-ai-memory`）严格分离：框架公开开源，提供规范、模板与命令行工具；个人记忆存放在你自己的 GitHub 私有仓库中，只放 Markdown 内容和 JSON 配置，不放可执行脚本。

### 1.1 标准目录结构

~~~text
my-ai-memory/
├── .ai-memory-repo          # 记忆库唯一 ID（UUID），init 时生成，同步时用来核对仓库身份
├── .gitignore               # 默认忽略 .env、*.key、*.pem、.DS_Store 等敏感与临时文件
├── memory.config.json       # 启用哪些工具、同步间隔、每个工具排除哪些 skill
├── rules/                   # AI 必须遵守的行为规则：每次会话都加载（渲染进入口区块）
│   ├── shared.md            #   所有工具共用规则
│   ├── claude-code.md       #   只对 Claude Code 生效
│   ├── codex.md             #   只对 Codex 生效
│   └── antigravity.md       #   只对 Antigravity 生效
├── profile/                 # 关于我的事实：AI 按需读取
│   ├── identity.md          #   一页纸个人概览（控制在 80 行以内）
│   └── stack-and-tools.md   #   技术栈、常用工具和环境
├── projects/
│   ├── _index.md            #   项目清单总表
│   └── <仓库名>.md           #   每个项目一份独立档案
├── skills/                  # 自己编写的 skill，每个一个子目录，内含 SKILL.md
└── skills-external.json     # 第三方 skill 和插件安装清单
~~~

### 1.2 各文件写什么

1. **`rules/`（体积上限：渲染后的整个入口区块不超过 8 KB / 8192 字节）**
   - 只写 AI 的行为规则（如语言偏好、方案设计准则、Git 操作红线、界面文案规范），不写关于“我是谁、做过什么项目”的事实。
   - `rules/` 每次会话都会随全局规则文件进入上下文，消耗上下文额度。超出 8 KB 时 `render` 仍会正常写入，但 `doctor` 会提示精简。
2. **`profile/identity.md`（行数上限：80 行以内）**
   - AI 只读一个文件时就读它。固定包含四个章节：
     - `身份与职责`：职位、所在团队和行业、主要工作内容；
     - `当前重点`：最近 1～3 个月正在推进的核心事项；
     - `常用 skill 速览`：每个 skill 一行，写清什么场景下触发；
     - `进行中的项目`：每个项目一行，链接到 `projects/<仓库名>.md`。
3. **`profile/stack-and-tools.md`**
   - 记录编程语言、框架、数据库、中间件、构建与部署工具，以及常用 AI 工具（Claude Code、Codex、Antigravity）在日常工作中的分工。
4. **`projects/_index.md`**
   - 采用 Markdown 表格，每个项目一行，包含四列：

| 列 | 说明 |
|---|---|
| 名称 | 与 `projects/` 下的档案文件名一致（不含 `.md`） |
| 一句话说明 | 这个项目是做什么的 |
| 仓库标识 | 规范化后的 git 远程地址（如 `github.com/org/repo`）；无远程仓库填 `local:<目录名>` |
| 状态 | `进行中` / `维护中` / `已结束` |

5. **`projects/<仓库名>.md`**
   - 固定包含 6 个章节：
     1. `目标与背景`
     2. `架构`：模块划分和技术选型
     3. `核心流程`：用编号步骤描述主要业务流程，必要时附 Mermaid 图
     4. `关键决策`：日期、决定、原因
     5. `当前进展与下一步`
     6. `代码在哪里`：仓库地址；项目仓库中有哪些 `AGENTS.md` / `CLAUDE.md`
   - **与项目仓库的分工**：项目仓库自己的 `AGENTS.md` / `CLAUDE.md` 继续负责“代码怎么写”；记忆库的项目档案负责“项目是什么、怎么运转、进展到哪了”。两者不互相复制。
6. **`skills-external.json`**
   - 自己编写的 skill 直接放入 `skills/<名称>/SKILL.md` 随记忆库版本化管理；第三方 skill 与插件只在 `skills-external.json` 中记录名称、来源、安装命令和适用工具：

~~~json
{
  "skills": [
    { "name": "officecli", "source": "<来源地址>", "install": "<安装命令>", "tools": ["claude-code", "codex"] }
  ],
  "plugins": [
    { "name": "superpowers", "tool": "claude-code", "install": "<安装命令>" }
  ]
}
~~~

### 1.3 `memory.config.json` 与本机 `local.json`

记忆库根目录的 `memory.config.json` 定义跨电脑一致的同步与工具配置：

~~~json
{
  "tools": ["claude-code", "codex", "antigravity"],
  "sync": { "intervalMinutes": 10 },
  "skills": { "exclude": { "antigravity": ["codex-change-summary"] } }
}
~~~

每台电脑上不同的本地路径与仓库身份校验信息不写进记忆库，而是由 `install` 生成在本机的 `~/.config/ai-memory-kit/local.json` 中。

---

## 2. 工具适配机制

### 2.1 适配表（`adapters/*.json`）

| 工具 | 全局规则文件 | skills 目录 |
|---|---|---|
| Claude Code | `~/.claude/CLAUDE.md` | `~/.claude/skills/` |
| Codex | `$CODEX_HOME/AGENTS.md`（默认 `~/.codex/AGENTS.md`） | `~/.codex/skills/`（或 `~/.agents/skills/`） |
| Antigravity | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills/` |

各工具路径配置在框架的 `adapters/*.json` 中，每个工具的 `skillsDir` 只选定唯一生效目录写入，避免同一个 skill 被重复加载。

### 2.2 入口区块（Entry Block）

`install`、`render` 与 `sync` 在每个启用工具的全局规则文件末尾维护一个带 `sha256` 校验摘要的区块：

~~~markdown
<!-- ai-memory-kit:begin hash=<区块正文的 sha256> -->
# 个人记忆库

记忆库：/Users/<用户>/my-ai-memory

## 读取
- 开始一个新任务前，先读 profile/identity.md。
- 在 git 仓库中工作时，运行 `git remote get-url origin`，把地址规范化成 `主机/组织/仓库`，在 projects/_index.md 中找到对应项目，然后读该项目的档案。
- 需要技术栈、环境信息时，读 profile/stack-and-tools.md。

## 写入
- 出现以下情况时，直接修改记忆库中对应的文件，并在当次回复末尾用一句话说明改了什么：
  - 我表达了新的长期偏好或工作规则 → rules/
  - 我的职责、当前重点、常用工具发生变化 → profile/
  - 项目的架构、流程、关键决策或进展发生变化 → projects/<仓库名>.md，并同步更新 _index.md
  - 新建了一个项目，或在 git 仓库中工作但 _index.md 里找不到它 → 任务完成时按 projects/_template.md 新建档案（读代码写清架构和核心流程），并在 _index.md 中加一行
- 不写入：一次性的临时信息、密钥和密码、可以直接从代码中读到的内容。
- 同一次对话中，把要写的内容攒到任务完成时一次写入，不要每轮对话都改文件。
- 只修改记忆库中的文件，不修改本区块；不在记忆库中执行 git 命令。

## 规则
<rules/shared.md 的内容>
<rules/<当前工具>.md 的内容>
<!-- ai-memory-kit:end -->
~~~

- **保留区块外内容**：除已被 `import` 导入 `rules/` 的全局文件（首次 `install` 时先备份至 `~/.config/ai-memory-kit/backups/original/` 再改写为只含区块，避免规则重复出现两遍）外，其余全局文件在区块外的内容只字不动。
- **防误覆盖保护**：若区块内容被手动修改导致实际 `sha256` 与区块头 `hash` 不一致，`render` 会先备份当前文件并报错拒绝覆盖；传入 `render --force` 时强制修复。

### 2.3 Skills 链接

- 记忆库 `skills/` 与框架内置 `skills/`（`memory-update`、`memory-bootstrap`）在各工具 `skillsDir` 中建立链接（macOS / Linux 使用符号链接，Windows 使用目录联接 `junction`）。
- 同名 skill 以记忆库 `skills/` 为准。
- 目标位置已存在同名真实目录时不覆盖，作为冲突列出。
- 所有由框架创建的链接均记录在 `~/.config/ai-memory-kit/state.json` 中，卸载时只清理受管链接并恢复被替换的原软链接。

---

## 3. 核心工作流

### 3.1 首次建档（只做一次）

1. **生成骨架**：运行 `node ~/ai-memory-kit/cli/index.js init ~/my-ai-memory`，从 `templates/` 生成记忆库骨架、`git init` 并配置仓库级 `user.name` 与 `user.email`。
2. **导入本机配置**：运行 `node ~/ai-memory-kit/cli/index.js import ~/my-ai-memory`，将各工具现有全局规则复制到 `rules/<工具>.md`，扫描各工具 skills 目录按真实路径去重后逐个分类（自研复制到 `skills/`，第三方记入 `skills-external.json`），列出失效软链接；此步骤不修改任何原文件。
3. **首次推送**：人工审阅导入结果后，关联 GitHub 私有仓库，完成首次提交并执行 `git push -u origin main`。
4. **安装**：运行 `node ~/ai-memory-kit/cli/index.js install ~/my-ai-memory`；记忆库还没有提交或远程还没有该分支时，`install` 报错并停止。
5. **AI 辅助建档**：在任一 AI 工具中调用 `memory-bootstrap` skill，将三份工具规则合并去重进 `rules/shared.md`，扫描指定项目目录生成项目档案初稿，并通过问答补全 `profile/identity.md`。改动由后台同步提交；改动文件超过数量护栏时手动运行一次 `sync --allow-large`。

### 3.2 新电脑安装

在新电脑上只需执行 3 条命令：

~~~bash
git clone <框架仓库地址> ~/ai-memory-kit
git clone <私有记忆库地址> ~/my-ai-memory
node ~/ai-memory-kit/cli/index.js install ~/my-ai-memory
~~~

`install` 依次完成：环境与远程仓库检查 → 按 `memory.config.json` 的 `author` 补齐仓库级提交者身份 → 备份全局规则文件 → 把记忆库目录加入 Claude 与 Codex 的允许读写目录 → 渲染入口区块与建立 skills 链接 → 询问并安装 `skills-external.json` 中尚未安装的第三方 skill 与插件 → 注册后台同步任务 → 运行 `doctor` 自检。

### 3.3 会话中读取与写入

- **按需读取**：由入口区块中的“读取”指引驱动，AI 在任务开始前读取 `profile/identity.md`，在代码仓库中按远程地址匹配 `projects/_index.md` 并读取对应项目档案。
- **直接写入与整理**：日常偏好或项目进展变化时 AI 直接修改记忆库对应文件；用户主动说“记一下……”或“整理记忆”时触发 `memory-update` skill，合并重复、删除过时信息并将超长文件压回限制内。AI 全程不执行任何 `git` 命令。

### 3.4 后台自动同步

后台定时任务（macOS `launchd`，每 10 分钟及登录时）自动运行 `ai-memory sync`，通过三道安全关卡保护：

1. **第一关：仓库身份核对**：逐项核对 `git rev-parse --show-toplevel`（带 `GIT_CEILING_DIRECTORIES`）、`.ai-memory-repo` ID、规范化远程地址与当前分支，防止提交到错误仓库。
2. **第二关：内容安全护栏**：仅按白名单路径暂存（`rules/**/*.md`、`profile/**/*.md`、`projects/**/*.md`、`skills/**`、`memory.config.json`、`skills-external.json`、`.ai-memory-repo`、`.gitignore`、`README.md`），拦截超过 1 MB 的大文件、二进制文件、嵌套 `.git`、指向外部的软链接、单次大批量删除（删除 > 5 个文件或 > 20% 已跟踪文件）以及疑似密钥内容。
3. **第三关：受控推送与重渲染**：核对 GitHub 仓库私有性后执行 `pull --rebase` 与普通 `push`（绝不使用 `--force`），同步完成后若规则或 skills 有更新则自动重新渲染本机入口区块与链接。

### 3.5 卸载

运行 `node ~/ai-memory-kit/cli/index.js uninstall`：将改写为只含区块的已导入全局文件从 `backups/original/` 恢复为安装前原文，其余全局文件移除入口区块，删除 `state.json` 记录的受管链接（若有替换过的旧软链接则恢复原指向），并注销后台同步任务。记忆库与备份目录完整保留。
