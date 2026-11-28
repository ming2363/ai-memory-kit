# 跨 AI、跨电脑的个人记忆库：设计文档

- 日期：2026-11-27
- 状态：已实现（v0.1.0）
- 名称：框架 `ai-memory-kit`（公开），记忆库 `my-ai-memory`（私有）

---

## 1. 目标

换 AI 工具或换电脑后，新的 AI 一开始就知道：

1. 我是谁、做什么工作、当前重点是什么；
2. 我常用哪些 skill，并且这些 skill 在新环境里直接可用；
3. 我做过哪些项目，每个项目的目标、架构、核心流程、关键决策和进展；
4. 我对 AI 的行为要求（语言、Git 操作、方案设计、文案等规则）。

同时，AI 在日常使用中会把新的信息写回记忆库，并自动同步到 GitHub 私有仓库，供其他电脑使用。

**支持的工具（第一版）**：Claude Code（含桌面版 Code 标签页）、Codex、Antigravity。

**验收标准**：

- 新电脑从零开始，执行 3 条命令（clone 框架、clone 记忆库、`install`），10 分钟内三个工具都能回答"我是谁、在做哪些项目"，并且 skills 可用；
- AI 在一台电脑上写入的记忆，10 分钟内出现在另一台电脑上，不需要手动操作；
- 卸载后，各工具的全局文件恢复成安装前的内容。

## 2. 已确认的决策

| 问题 | 决定 |
|---|---|
| 框架与记忆是否分开 | 分开：框架公开开源，记忆放个人私有仓库 |
| AI 怎么读记忆 | 在各工具的全局规则文件中插入入口区块，AI 按需读取记忆文件（不使用 MCP，不把全部内容塞进全局规则） |
| AI 怎么写记忆 | AI 直接修改记忆文件，事后通过 git 历史查看和回滚 |
| 怎么同步到 GitHub | 后台定时任务自动 pull / commit / push；AI 本身不执行 git 操作 |
| 公司项目 | 完整记录业务逻辑和流程 |
| 全局规则 | 合并成一份共享规则，加上每个工具各自的补充规则 |
| Skills | 自己写的搬进记忆库；第三方的只记安装清单 |
| 操作系统 | 设计上跨平台；第一版完整实现 macOS |

## 3. 总体架构

```
┌──────────────────────────┐        ┌──────────────────────────────┐
│ ai-memory-kit（公开）      │        │ my-ai-memory（私有）           │
│ 方法论 + 模板 + 命令行工具   │        │ 规则、个人档案、项目档案、skills │
└────────────┬─────────────┘        └──────────────┬───────────────┘
             │ install / sync 读取记忆库，写入各工具     │
             ▼                                         │ AI 直接读写文件
┌───────────────────────────────────────────────────────────────────┐
│ 本机各工具                                                          │
│  ~/.claude/CLAUDE.md   ~/.codex/AGENTS.md   ~/.gemini/GEMINI.md    │
│     └─ 入口区块（共享规则 + 工具补充规则 + 读写记忆的指引）              │
│  skills 目录：软链接（Windows 用目录联接）指向记忆库 skills/ 和框架 skills/ │
└───────────────────────────────────────────────────────────────────┘
             ▲
             │ 后台定时任务（launchd，每 10 分钟 + 登录时）
             │ commit → pull --rebase → push → 必要时重新渲染入口区块
          GitHub 私有仓库
```

职责划分：

- **框架**只提供规范和工具，不含任何个人内容。升级框架只需 `git pull` 框架仓库，不影响记忆库。
- **记忆库**只放内容和一份配置，不放脚本。
- **各工具的全局文件**中只有一个由框架生成的区块，其余内容保持用户原样。

## 4. 私有记忆库

### 4.1 目录结构

```
my-ai-memory/
├── .ai-memory-repo          # 记忆库 ID，init 时生成，同步时用来确认仓库身份
├── .gitignore               # 默认忽略 .env、*.key、*.pem、.DS_Store 及编辑器/AI 工具本地目录等
├── memory.config.json       # 启用哪些工具、同步间隔、排除哪些 skill、提交者姓名与邮箱
├── rules/                   # AI 必须遵守的规则：每次会话都加载（渲染进入口区块）
│   ├── shared.md            #   所有工具共用
│   ├── claude-code.md       #   只对 Claude Code 生效
│   ├── codex.md             #   只对 Codex 生效
│   └── antigravity.md       #   只对 Antigravity 生效
├── profile/                 # 关于我的事实：按需读取
│   ├── identity.md          #   一页纸概览
│   └── stack-and-tools.md   #   技术栈、常用工具和环境
├── projects/
│   ├── _index.md            #   项目清单
│   └── <仓库名>.md           #   每个项目一份档案
├── skills/                  # 自己写的 skill，每个一个目录，内含 SKILL.md
└── skills-external.json     # 第三方 skill 和插件清单
```

### 4.2 各文件写什么

**rules/** 只写 AI 的行为规则，不写关于我的事实。它每次会话都会进入上下文，消耗 AI 额度，所以渲染后的整个入口区块不超过 8 KB（约 3～4 千 token）。目前 `CLAUDE.md` 和 `AGENTS.md` 合计约 5.3 KB，合并去重后应低于这个数。`render` 超出上限时仍然渲染，但 `doctor` 会提示精简。

**profile/identity.md**：AI 只读一个文件时就读它。控制在 80 行以内，包括：

- 身份与职责：职位、所在团队和行业、主要工作内容；
- 当前重点：最近 1～3 个月在做什么；
- 常用 skill 速览：每个 skill 一行，写清什么时候用；
- 进行中的项目：每个一行，链接到 `projects/` 下的档案。

**profile/stack-and-tools.md**：语言、框架、数据库、中间件、构建和部署工具、常用 AI 工具及其分工。

**projects/_index.md**：表格形式，每个项目一行：

| 列 | 说明 |
|---|---|
| 名称 | 与档案文件名一致 |
| 一句话说明 | 这个项目是做什么的 |
| 仓库标识 | 规范化后的 git 远程地址，例如 `github.com/org/repo`；没有远程仓库的项目填 `local:<目录名>` |
| 状态 | 进行中 / 维护中 / 已结束 |

**projects/<仓库名>.md**：固定章节：

1. 目标与背景
2. 架构：模块划分和技术选型
3. 核心流程：用编号步骤描述主要业务流程，必要时附 Mermaid 图
4. 关键决策：日期、决定、原因
5. 当前进展与下一步
6. 代码在哪里：仓库地址；项目仓库中有哪些 AGENTS.md / CLAUDE.md

**与项目仓库的分工**：项目仓库自己的 AGENTS.md / CLAUDE.md 继续负责"代码怎么写"；记忆库的项目档案负责"项目是什么、怎么运转、进展到哪了"。两者不互相复制。

**skills-external.json** 示例：

```json
{
  "skills": [
    { "name": "officecli", "source": "<来源地址>", "install": "<安装命令>", "tools": ["claude-code", "codex"] }
  ],
  "plugins": [
    { "name": "superpowers", "tool": "claude-code", "install": "<安装命令>" }
  ]
}
```

### 4.3 memory.config.json

```json
{
  "tools": ["claude-code", "codex", "antigravity"],
  "sync": { "intervalMinutes": 10 },
  "skills": { "exclude": { "antigravity": ["codex-change-summary"] } },
  "author": { "name": "<提交姓名>", "email": "<提交邮箱>" }
}
```

`author` 由 `init` 写入并随仓库同步到其他电脑；新电脑执行 `install` 时若检测到记忆库缺少仓库级 `user.name` / `user.email`，会自动从 `author` 写入仓库级 git 配置（也可用 `--author-name` / `--author-email` 参数覆盖）。每台电脑上不同的东西（记忆库和框架所在路径）不写在这里，而是写在本机的 `~/.config/ai-memory-kit/local.json` 中，由 `install` 生成。

## 5. 公开框架

```
ai-memory-kit/
├── spec/                 # 方法论：目录规范、文件写法、AI 读写规则（即本文第 4、6、7 节的对外版本）
├── templates/            # 记忆库空白骨架，init 时复制
├── examples/             # 一个虚构人物的完整示例
├── adapters/             # 每个工具一份 JSON：全局规则文件路径、skills 路径
├── skills/
│   ├── memory-update/    # "记一下""整理记忆"：写入和整理记忆
│   └── memory-bootstrap/ # 首次建档：扫描指定项目目录并结合访谈，生成 profile 和项目档案初稿
├── cli/                  # Node 命令行，零依赖，Node 18 及以上
└── README.md
```

`examples/` 中只使用虚构的人物、公司和项目，不从真实记忆库删改得来。

## 6. 工具适配

### 6.1 适配表

| 工具 | 全局规则文件 | skills 目录 |
|---|---|---|
| Claude Code | `~/.claude/CLAUDE.md` | `~/.claude/skills/` |
| Codex | `$CODEX_HOME/AGENTS.md`，默认 `~/.codex/AGENTS.md` | 官方文档为 `~/.agents/skills/`；本机现有 skills 在 `~/.codex/skills/` |
| Antigravity | `~/.gemini/GEMINI.md`（候选：`~/.gemini/config/GEMINI.md`、`~/.gemini/config/AGENTS.md`、`~/.gemini/config/rules/`） | 官方文档为 `~/.gemini/config/skills/`；旧路径 `~/.gemini/antigravity/skills/`；本机现有 `~/.gemini/skills/` |

这些路径随工具版本变化，所以写在 `adapters/*.json` 中（支持可选 `toolDir` 字段指定工具主目录，未配置时取 `rulesFile` 所在目录），不写死在代码里。写入 `rulesFile` 前确保其父目录存在。每个工具的 skills 目录只选一个写入，避免同一个 skill 被加载两次。Codex 和 Antigravity 选哪个目录与规则路径，在实现第一步实测确定（见第 12 节）。

### 6.2 入口区块

`install` 和 `sync` 在每个工具的全局规则文件末尾维护一个区块。区块外的内容一律不动，只有一个例外：`import` 已经把某个文件的原有内容导入 `rules/` 时，`install` 会先备份这个文件，再把它改写为只含区块，避免同一批规则出现两遍。Antigravity 对单个规则文件有 `24,000` 字节截断上限，当 Antigravity 全局规则文件总大小超过 `24,000` 字节时，`doctor` 会给出提示。

```markdown
<!-- ai-memory-kit:begin hash=<区块内容的 sha256> -->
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
  - 新建了一个项目 → 按模板新建档案，并在 _index.md 中加一行
- 不写入：一次性的临时信息、密钥和密码、可以直接从代码中读到的内容。
- 同一次对话中，把要写的内容攒到任务完成时一次写入，不要每轮对话都改文件。
- 只修改记忆库中的文件，不修改本区块；不在记忆库中执行 git 命令。

## 规则
<rules/shared.md 的内容>
<rules/<当前工具>.md 的内容>
<!-- ai-memory-kit:end -->
```

为什么把规则内容直接渲染进区块，而不是写一个"去读某个文件"的引用：Claude Code 支持 `@路径` 导入，但 Codex 的 AGENTS.md 不支持导入；三个工具统一用渲染，行为一致。代价是规则更新后需要重新渲染，这一步由 `sync` 自动完成（第 7.5 节）。

### 6.3 Skills 链接

- 记忆库 `skills/` 下的每个 skill 和框架 `skills/` 下的每个 skill，各自在工具的 skills 目录中建立一个链接：macOS / Linux 用软链接，Windows 用目录联接（junction，不需要管理员权限）。
- 名称冲突时以记忆库为准。
- 目标位置已有同名的真实目录（不是链接）时不覆盖，记录为冲突，在 `install` 结束时列出。
- `install` 会把创建的每个链接记录在 `~/.config/ai-memory-kit/state.json` 中，卸载时只删除这些链接。

### 6.4 目录写权限

为了让 AI 在任意项目工作目录的会话中都能直接把新信息写回记忆库，而不会被工具的目录沙箱拦截：

- **Claude Code**：`install` 将记忆库目录加入 `~/.claude/settings.json` 的 `permissions.additionalDirectories` 数组。
- **Codex**：`install` 用零依赖方式将记忆库目录加入 `$CODEX_HOME/config.toml` 的 `[sandbox_workspace_write]` 表下的 `writable_roots` 数组（文件或表不存在时按需创建）。
- 修改前先用 `backup.js` 备份原配置文件；只增加记忆库目录这一项，不动其他配置；已存在时不重复添加；在 `state.json` 中记录添加了什么，`uninstall` 时只移除自己加的那一项。
- `doctor` 检查 Claude Code 和 Codex 的记忆库写权限是否已配置。Antigravity 的非工作区写权限配置方式在实现第一步实测确认（见第 12 节）。

## 7. 核心流程

### 7.1 首次建档（只做一次）

1. `ai-memory init ~/my-ai-memory`：从模板生成记忆库骨架，`git init`，交互询问提交者姓名和邮箱后写进 `memory.config.json` 的 `author` 字段并设置仓库级 git 配置，提示在 GitHub 上创建私有仓库、设置远程地址。
2. `ai-memory import`：导入本机已有内容
   - 把三个工具全局文件中现有的内容分别复制到 `rules/claude-code.md`、`rules/codex.md`、`rules/antigravity.md`；
   - 扫描各工具 skills 目录，解析软链接并按 skill 名称归并去重（每个名称只问一次归属；同名但真实路径不同且内容不同时，列出各自路径供选择保留哪一份），然后逐个询问：属于自己写的（移入 `skills/`），还是第三方的（记入 `skills-external.json`）；
   - 指向不存在目录的失效链接（例如本机的 skip-maven-cli-validation）列出来，由你决定删除还是找回；
   - 在 `state.json` 中记录哪些全局文件已被导入；
   - 不修改任何原文件，原内容在 `install` 前保持原样。
3. 你审阅导入的内容，在记忆库手动完成首次提交并执行 `git push -u origin main` 推送到 GitHub 私有仓库。
4. 执行 `ai-memory install ~/my-ai-memory`：此时框架内置的 `memory-bootstrap` 和 `memory-update` 两个 skill 以及记忆库自研 skills 一并被链接进各工具，并配好入口区块、目录写权限与后台同步任务。
5. 在任一工具中使用 `memory-bootstrap` skill：
   - 把三份 `rules/` 中重复的通用规则合并进 `rules/shared.md`，各工具文件中只留特有规则；
   - 扫描你指定的项目目录（README、目录结构、`.git/config` 远程地址），生成项目档案初稿；
   - 通过几轮问答补全 `profile/identity.md` 与 `profile/stack-and-tools.md`。
6. 后续改动由后台同步自动提交推送并重新渲染（若 `memory-bootstrap` 改动的文件数超过数量护栏，用 `ai-memory sync --allow-large` 手动跑一次）。

### 7.2 新电脑安装

```bash
git clone <框架地址> ~/ai-memory-kit
git clone <私有记忆库地址> ~/my-ai-memory
node ~/ai-memory-kit/cli/index.js install ~/my-ai-memory
```

`install` 依次执行：

1. 检查 Node 版本、git 是否可用、记忆库已有提交且远程仓库已有对应分支（否则用中文报错说明先完成首次提交和推送）、GitHub 仓库是否为私有；检测到记忆库缺少仓库级 `user.name` / `user.email` 时从 `memory.config.json` 的 `author` 字段写入（`--author-name` / `--author-email` 参数保留作为覆盖）；
2. 修改某个全局规则文件或工具权限配置文件前，先备份到 `~/.config/ai-memory-kit/backups/`（最新备份与当前文件内容完全相同时不再新建备份）；
3. 为每个启用的工具配置记忆库目录写权限（第 6.4 节）、渲染入口区块、建立 skills 链接；已导入的全局文件改写为只含区块（第 6.2 节）；
4. 列出 `skills-external.json` 中本机还没安装的项（Claude 插件通过读取 `~/.claude/plugins/installed_plugins.json` 判断），逐个询问是否执行安装命令；
5. 注册后台同步任务；
6. 运行一次 `doctor`，输出结果。

### 7.3 会话中读取

由入口区块中的"读取"规则驱动，AI 按需读取文件，不需要额外服务。

### 7.4 会话中写入

- 自动写入：由入口区块中的"写入"规则驱动，AI 直接修改文件。
- 主动写入：说"记一下……"或"整理记忆"，触发 `memory-update` skill。整理时会合并重复内容、删除过时信息、把超长文件压回限制内。

### 7.5 后台同步

由 launchd 每 10 分钟运行一次 `ai-memory sync`，登录时也运行一次。

后台同步没有人在旁边看，所以设计成：**任何一项检查不通过就停止，不做任何 git 写操作**，发出系统通知并写入同步日志。宁可这一轮不同步，也不提交到错误的仓库、不提交不该提交的内容。

**第一关：确认是记忆库本身（防止提交到别的仓库）**

`install` 时在本机 `local.json` 中记录四项身份信息，之后每次 `sync` 都逐项核对：

| 核对项 | 防止的情况 |
|---|---|
| `git rev-parse --show-toplevel` 必须与记录的路径完全相同；运行 git 时设置 `GIT_CEILING_DIRECTORIES` 为记忆库的上级目录 | 记忆库目录被删除或移走后，git 向上找到并操作上级目录的仓库（例如用户主目录本身是 dotfiles 仓库） |
| 仓库根目录的 `.ai-memory-repo` 文件中的 ID，与 `local.json` 中的一致 | 路径上换成了另一个仓库（例如误把项目仓库 clone 到了这个路径） |
| `origin` 的地址规范化后，与记录的地址一致 | 远程地址被改成了其他仓库 |
| 当前分支是记录的分支（默认 `main`），且不处于 rebase、merge 等未完成状态 | 在错误的分支上提交，或在半完成的状态上继续操作 |

拉取和推送都直接使用记录的地址和分支，例如 `git push <记录的地址> HEAD:refs/heads/main`，不依赖可被修改的 `origin` 配置。推送前再做一次私有仓库检查（第 10 节）。

**第二关：只提交该提交的内容（防止把别的东西提交进去）**

- **白名单暂存**：不使用 `git add -A`，只暂存以下路径中的改动：`rules/**/*.md`、`profile/**/*.md`、`projects/**/*.md`、`skills/**`、`memory.config.json`、`skills-external.json`、`.ai-memory-repo`、`.gitignore`、`README.md`。白名单以外的文件不暂存、不提交，在日志和系统通知中列出，但不阻断白名单内文件的提交和推送；`doctor` 持续显示存在的白名单外文件。
- **单文件限制**：单个文件超过 1 MB，或者 `skills/` 以外出现二进制文件，这一轮停止。
- **禁止嵌套仓库和外部链接**：任何子目录中含 `.git`，或者存在指向记忆库外部的软链接，这一轮停止。防止把整个第三方仓库或本机其他目录带进来。
- **数量护栏**：一次同步新增或修改超过 50 个文件、删除超过 5 个文件，或删除的文件超过已跟踪文件的 20%，这一轮停止。防止 AI 误操作或目录被清空后，把大批删除同步到 GitHub，进而传到其他电脑。首次建档在 `init` / `import` 后由你手动审阅提交并推送；`memory-bootstrap` 或整理记忆产生大批改动超过护栏时，用 `sync --allow-large` 手动执行一次。
- **密钥扫描**：对本轮将要提交的每个文件扫描（装有 `gitleaks` 时只扫描待提交文件），发现疑似密钥就停止。

**第三关：提交和推送本身的约束**

- 提交者身份使用记忆库中单独设置的姓名和邮箱（仓库级 `user.name`、`user.email`，由 `init` 写入 `memory.config.json` 的 `author` 并在 `install` 缺少本地配置时自动写入，支持 `--author-name` / `--author-email` 覆盖），不沿用全局 git 配置，避免带上公司邮箱；`doctor` 检查仓库级身份是否已配置。
- 只用 `pull --rebase` 和普通 `push`，任何情况下都不使用 `--force`，也不自动解决冲突。
- 每次提交的文件清单写入 `~/.config/ai-memory-kit/sync.log`；`doctor` 显示最近 20 次同步记录。
- `sync --dry-run` 只列出这一轮会提交的内容和每项检查的结果，不做任何写操作。安装后第一周建议先用它看几次。

**执行顺序**

1. 获取文件锁，防止同一时间运行两次；
2. 第一关的身份核对；
3. 第二关的内容检查，按白名单暂存改动；
4. 有暂存内容时提交，提交信息为 `自动同步：<主机名> <时间>`；
5. 从记录的地址和分支执行 `git pull --rebase`：
   - 出现冲突时执行 `git rebase --abort`，本地提交保留；
   - 在 `state.json` 中记录冲突状态，并发出一次系统通知；
   - 本轮停止；之后每轮只重试 pull，冲突解决前不再发通知；
6. 私有仓库检查通过后，推送到记录的地址和分支；
7. 用当前的 `rules/`、`skills/` 和 `memory.config.json` 计算应有的区块内容和链接，与已安装的不一致时重新渲染。这样无论改动来自其他电脑，还是本机 AI 刚改了 rules，都会在本轮生效。

**资源占用控制**

正常情况下占用很小：记忆库是纯文本，加上 git 历史，一年预计几 MB 到几十 MB；每 10 分钟一次同步，单次运行不到 1 秒，没有常驻进程。真正可能出问题的是下面这些会"只增不减"或"卡住不退出"的地方，逐一设上限：

| 风险 | 控制 |
|---|---|
| 同步日志无限增长 | `sync.log` 超过 1 MB 时轮转，只保留最近 2 份 |
| 备份文件越积越多 | 每个全局文件最多保留最近 10 份备份；最新一份普通备份与当前文件内容完全相同时不再新建备份 |
| 临时文件残留 | 不在磁盘上创建临时目录；密钥扫描直接读取工作区文件 |
| git 在后台等待输入账号密码，或因系统语言导致输出格式变化 | 所有 git 子进程统一设置 `GIT_TERMINAL_PROMPT=0` 和 `LC_ALL=C`，SSH 使用 `BatchMode=yes`；需要登录时直接失败并通知，不会等待 |
| 网络卡住导致同步不结束 | 整次同步超时 2 分钟，超时后结束所有子进程 |
| 进程崩溃后锁文件残留，之后的同步永远跳过 | 锁文件记录进程号和开始时间；进程已不存在或超过 5 分钟就视为失效并清除 |
| 运行时间过长或多个同步堆积 | 文件锁保证同一时间只有一个同步；launchd 在电脑睡眠时不运行，唤醒后补一次 |
| git 仓库碎片 | 依赖 git 自带的 `gc --auto`，不额外处理 |

`doctor` 会显示记忆库仓库大小、日志和备份的总大小，以及最近一次同步用时。

### 7.6 卸载

`ai-memory uninstall`：被改写为只含区块的全局文件从备份恢复，其余全局文件只删除入口区块；移除 `state.json` 中记录的由 `install` 添加的目录写权限配置项（Claude `settings.json` 与 Codex `config.toml`）；删除 `state.json` 中记录的链接；注销后台任务。记忆库和备份文件不删除。

## 8. 命令行

| 命令 | 作用 |
|---|---|
| `init <路径>` | 从模板生成记忆库骨架，写入 `author` 并配置仓库级 git 身份 |
| `import [记忆库路径]` | 导入本机已有的全局规则和 skills |
| `install [记忆库路径] [--force] [--author-name <姓名>] [--author-email <邮箱>]` | 配置目录权限、渲染入口区块、建立链接、安装第三方 skill、注册同步任务 |
| `render [--force]` | 只重新渲染入口区块和链接（sync 内部也会调用） |
| `sync [--dry-run] [--allow-large]` | 执行一次第 7.5 节的同步流程 |
| `doctor` | 检查各项是否正常（见第 9 节） |
| `uninstall` | 撤销 install 所做的一切 |

## 9. 异常处理

| 情况 | 处理 |
|---|---|
| 入口区块被手动修改（实际内容的 hash 与区块头记录的不一致） | `render` 不覆盖，把当前区块备份后报错；`doctor` 显示为异常。用 `render --force` 强制覆盖 |
| Codex 目录存在 `AGENTS.override.md` | Codex 会优先加载 `AGENTS.override.md` 并忽略 `AGENTS.md`，`doctor` 报异常提醒处理 |
| Antigravity 全局规则文件总大小超过 `24,000` 字节 | 超出单文件 `24 KB` 上限可能导致末尾入口区块被截断，`doctor` 给出提示 |
| 全局文件被工具或其他程序整体重写，区块消失 | 下一次 `sync` 时重新追加 |
| 适配表中的路径不存在（工具没装或换了路径） | 跳过该工具，`doctor` 显示为异常 |
| `launchd` plist 中的 `node` 路径或 `cli` 路径不存在 | Node 升级或框架目录移动导致定时任务失效，`doctor` 报异常提示重新运行 `install` |
| 同步时仓库身份核对或内容检查不通过 | 不做任何 git 写操作，发出系统通知，写入同步日志；问题解决前每轮都会重新检查，但只通知一次 |
| 同步冲突 | 见第 7.5 节执行顺序第 5 步；手动在记忆库中解决冲突后，下一次 `sync` 自动恢复 |
| 发现疑似密钥 | 不提交、不推送，系统通知，`doctor` 列出可疑文件和行号 |
| 存在白名单以外的文件 | 不暂存、不提交，不阻断其余白名单文件同步，在日志和通知中列出，`doctor` 持续显示 |
| 记忆膨胀 | `doctor` 检查每个文件是否超出第 4.2 节的行数与体积限制，超出就提示执行"整理记忆" |
| 网络不可用 | 本轮只做本地提交，下一轮再推送 |

`doctor` 的检查项：入口区块是否存在且 hash 一致（含 Codex 是否存在 `AGENTS.override.md`、Antigravity 文件总大小是否超过 24,000 字节）；Claude 和 Codex 的记忆库目录写权限是否已配置；记忆库仓库级 `user.name` / `user.email` 是否已配置；skills 链接是否有效；是否存在白名单以外的文件；后台任务是否已注册、plist 内 `node` 和 `cli` 路径是否存在以及最近一次运行的结果；是否有未解决的同步冲突；是否有超长文件；`skills-external.json` 中的第三方 skill 和插件是否安装齐全（Claude 插件读取 `~/.claude/plugins/installed_plugins.json` 判断，未安装项给出提示）。

## 10. 安全与隐私

- 记忆库必须是私有仓库。`install` 和 `sync` 不带登录凭证请求 `https://api.github.com/repos/<组织>/<仓库>`：返回 200 说明仓库是公开的，拒绝安装或推送；返回 404 说明是私有的。远程不在 GitHub 时跳过这项检查。
  - 这个接口不带凭证时，每个公网 IP 每小时只能请求 60 次；公司网络下很多人共用一个出口 IP，很容易用完。所以只在有提交要推送时才检查，结果缓存 24 小时。
  - 被限流或网络错误导致无法判断时：7 天内检查过且结果为私有，就继续推送；否则本轮不推送，只保留本地提交。
- 密钥扫描：本机装有 `gitleaks` 时只扫描本轮将要提交的文件（`spawnSync` 设置 10 MB 输出缓冲上限），否则用内置规则（常见 token 前缀、`password=`、私钥头等）。
- AI 不执行 git 操作，所有提交和推送都由后台任务完成，与你现在 Codex 全局规则中"AI 不得擅自提交推送"的要求一致。
- 框架仓库中只有虚构示例，CI 中对框架仓库也运行密钥扫描。

## 11. 测试

**自动测试**（在临时目录中模拟 HOME，不碰真实配置）：

- 渲染与备份：首次插入、重复执行结果不变、规则变化后更新、区块外内容不变、hash 不一致时拒绝覆盖、最新备份与当前文件内容相同时不重复新建备份；
- 目录写权限：Claude `settings.json` 与 Codex `config.toml`（覆盖文件不存在、表不存在、表存在但无 `writable_roots`、已有其他元素四种情况）的增补、已存在不重复添加，以及卸载时只移除自己添加的那一项；
- 链接与导入：链接创建、名称冲突、已有真实目录时不覆盖、卸载只删除自己创建的链接；`import` 同名但真实路径不同的 skill 按名称归并、内容不同时列出各自路径供选择；
- 安装前置与身份：新克隆仓库 `install` 自动从 `memory.config.json` 的 `author` 写入仓库级身份、无提交或远程无对应分支时 `install` 报错、所有 git 子进程携带 `LC_ALL=C` 与 `GIT_TERMINAL_PROMPT=0`；
- 同步：用一个本地裸仓库加两个克隆模拟两台电脑，覆盖正常同步、冲突、发现密钥、离线等情况；存在白名单以外的文件时，验证白名单外文件没有被提交，而白名单内文件正常提交和推送；
- 同步防误提交，每种情况都要验证"没有产生任何提交和推送"：
  - 记忆库目录被删除，而上级目录是另一个 git 仓库；
  - 路径上换成了另一个仓库（ID 文件不一致）；
  - `origin` 被改成了其他地址；
  - 处于其他分支或 rebase 未完成；
  - 出现超过 1 MB 的文件、`skills/` 以外的二进制文件、嵌套 `.git`、指向外部的软链接；
  - 一次删除超过 5 个文件；
  - 远程仓库是公开的；
- 健康检查（`doctor`）：覆盖权限缺失、仓库级身份缺失、Codex `AGENTS.override.md`、Antigravity 规则文件超 `24,000` 字节、`launchd` plist 内 `node`/`cli` 路径失效、白名单外文件提示及第三方 skill/插件未安装提示；
- 卸载：全局文件与权限配置恢复到安装前的内容。

**人工验收**（在本机）：

1. 分别新开 Claude Code、Codex、Antigravity 会话，问"我是谁、在做哪些项目"，回答应来自记忆库；
2. 在某个项目中说一个新的长期偏好，确认对应文件被修改，并在 10 分钟内推送到 GitHub；
3. 在第二个克隆中模拟另一台电脑，确认能拉取到并重新渲染；
4. 在每个工具中确认 skills 可用（Antigravity 在 Agent 侧边栏的 Customizations 菜单中查看）。

## 12. 第一版范围

**包含**：第 4～11 节的全部内容；macOS 上的 launchd 同步。

**不包含，后续版本再做**：

- Windows 计划任务、Linux cron / systemd 的同步注册（命令行其他部分第一版就按跨平台编写）；
- MCP 记忆服务（记忆规模大到需要检索时再接）；
- 发布到 npm（第一版通过 clone 框架仓库使用）；
- ChatGPT、Claude 网页版等网页端工具（它们不能读本地文件）。

**实现第一步需要实测确定的事项**：

- Codex 从 `~/.agents/skills/` 和 `~/.codex/skills/` 中实际加载哪一个；
- Antigravity 从三个候选 skills 目录中实际加载哪一个；
- Antigravity 读取哪个全局规则文件（依次实测 `~/.gemini/GEMINI.md`、`~/.gemini/config/GEMINI.md`、`~/.gemini/config/AGENTS.md`、`~/.gemini/config/rules/`）；
- Antigravity 对非工作区目录（记忆库目录）的全局写权限配置方式（`Settings > General > Global Permissions` 对应的配置文件路径与字段结构）。

测试方法：在每个候选目录和候选规则文件各放测试探针，并在 Antigravity 设置界面配置测试路径观察配置文件变化，把结果写入 `adapters/*.json`。
