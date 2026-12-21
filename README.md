![青绿山峦](docs/images/banner.png)

# Strata 跬步

*不积跬步，无以至千里。*

**个人职业资产积累与管理工作台**

Strata 是一个面向长期职业发展的个人工作台，帮助你记录工作经历、沉淀专业思考、积累个人能力，让每一次实践与思考都能成为未来可以复用的资产。

[功能介绍](#功能介绍) · [岗位流](#岗位流) · [工作台设置](#工作台设置) · [快速体验](#快速体验) · [本地运行](#本地运行与数据保存) · [配置 AI](#配置-ai-对话) · [技术方案](#技术方案) · [版本演进](#版本演进) · [未来规划](#未来规划)

![Strata 工作台全景：项目库与 AI 助手复盘评测决策](docs/images/overview.png)

## 为什么叫 Strata？

Strata，意为地层。每一层都有自己的形成过程，记录着不同阶段的经历与变化。

跬步，出自《荀子·劝学》。

> 不积跬步，无以至千里；不积小流，无以成江海。

**跬步，描述我们每天在做的事情。**

**Strata，描述这些事情经年累月后形成的结果。**

## 产品理念

| 模块 | 理念 |
| --- | --- |
| [项目库](#项目库) | 积累每一段实践 |
| [灵感库](#灵感库) | 留住每一次思考 |
| [问题库](#问题库) | 完善每一次认知 |
| [历史对话](#ai-助手与历史对话) | 记录每一次探索 |
| [岗位流](#岗位流) | 发现下一步的可能 |

不需要一次性完成一篇完美的项目复盘。

今天记录一个判断，明天补充一个数据，下周整理一次思考。这些都是跬步。

我们相信，职业成长过程中产生的经验、判断、思考与认知，值得被认真保存。

也许今天记录的一次项目决策，半年后会成为绩效总结的素材，一年后会成为面试中的案例，几年后会成为重新认识自己、判断职业方向的依据。

**让过去付出的努力，持续为未来创造价值。**

---

## 功能介绍

一次项目结束后，你可能还记得最终的成果，却已经想不起当时为什么选择这个方案、遇到了哪些困难，又是如何解决的。

而这些细节，往往最能体现一个人的专业能力。

下面以一次 Agent 评测项目为例，看看如何通过 Strata，将日常工作中的零散记录，逐渐沉淀为可以反复使用的职业资产。

*以下内容均使用虚构的项目数据进行演示，工作模式为预设方案预览，其余功能截图来自 Strata Demo。*

### 灵感库

<table><tr><td width="52%" valign="middle">
<p><strong>留住每一次思考。</strong></p>
<p>工作中的灵感往往来得很快，也消失得很快。你可以随时记录一个想法、一个判断，或者一个尚未想清楚的问题。</p>
<p>例如，在一次 Agent 评测结束后，你突然意识到：</p>
<blockquote>
<p>如果只看整体任务成功率，就无法判断问题究竟出在意图识别、工具调用，还是最终回答。</p>
</blockquote>
<p>打开灵感库，随手记下，自动保存。等到下一次项目复盘时，再通过关键词搜索找回这段思考。</p>
</td><td width="48%" align="center"><a href="docs/images/notes.png"><img src="docs/images/notes.png" width="410" alt="灵感库"></a></td></tr></table>

### 项目库

<table><tr><td width="65%" valign="middle">
<p><strong>积累每一段实践。</strong></p>
<p>一个项目值得记录的，除了最终成果，还有过程中做过的判断、比较过的方案，以及解决过的问题。</p>
<p>在「搭建多模型任务评测框架」项目中，你可以记录：</p>
<ul>
<li>为什么需要对不同模型进行评测？</li>
<li>为什么整体任务成功率不足以反映真实表现？</li>
<li>如何将评测拆解到意图识别、工具调用和结果生成等环节？</li>
<li>最终发现了哪些问题，采取了哪些优化措施？</li>
</ul>
<p>支持从已有文档导入内容，将不同阶段的关键经历归入同一个项目，并保留相关附件。</p>
</td><td width="35%" align="center"><a href="docs/images/projects.png"><img src="docs/images/projects.png" width="250" alt="多模型任务评测复盘与两份附件"></a></td></tr></table>

### 问题库

<table><tr><td width="52%" valign="middle">
<p><strong>完善每一次认知。</strong></p>
<p>同一段经历，面对不同的问题，可以有不同的讲法。</p>
<p>为每个问题沉淀自己的回答，关联相关项目经历，并持续更新回答内容与准备程度。</p>
<p>随着实践和理解不断深入，同一个问题也可以拥有越来越成熟的答案。</p>
</td><td width="48%" align="center"><a href="docs/images/questions.png"><img src="docs/images/questions.png" width="410" alt="问题库"></a></td></tr></table>

| 面试问题 | 回答侧重点 |
|---|---|
| 你是如何设计 Agent 评测体系的？ | 评测目标、任务拆解、指标设计 |
| 为什么不能只看整体成功率？ | 指标局限性、失败案例、问题归因 |
| 如何根据评测结果推动产品优化？ | 问题定位、方案选择、效果验证 |

### AI 助手与历史对话

<table><tr><td width="65%" valign="middle">
<p><strong>记录每一次探索。</strong></p>
<p>当你已经积累了一段时间的项目经历、灵感和问题，AI 可以帮助你重新组织和理解这些内容。</p>
<p>在「本次上下文」里，你可以选择求职偏好、当前简历，以及最多 3 条项目故事。选择只对当前会话生效。</p>
<p>有价值的回复可以保存至项目库或问题库。所有历史讨论也可以随时回顾、继续追问，让一次对话成为下一次思考的起点。</p>
</td><td width="35%" align="center"><a href="docs/images/context.png"><img src="docs/images/context.png" width="235" alt="本次上下文：求职偏好、当前简历和选中的项目故事"></a></td></tr></table>

| 选择的上下文 | 可以向 AI 提出的问题 |
|---|---|
| 一段项目经历 | 帮我梳理这个项目中最关键的三个决策。 |
| 多段项目经历 | 这些项目体现了我哪些共同的能力？ |
| 项目经历＋当前简历 | 简历里的哪一句最值得补充项目证据？ |
| 项目经历＋求职偏好 | 结合我的目标方向，面试时应该重点讲哪项决策？ |

### 岗位流

<table><tr><td width="52%" valign="middle">
<p><strong>发现下一步的可能。</strong></p>
<p>当你开始关注新的职业机会，Strata 可以根据个人背景与求职偏好，按需获取、筛选和评估岗位，帮助你减少重复搜索与信息整理的时间。</p>
</td><td width="48%" align="center"><a href="docs/images/jobs.png"><img src="docs/images/jobs.png" width="420" alt="岗位流与匹配依据"></a></td></tr></table>

| 功能 | 说明 |
|---|---|
| 岗位采集 | 按需搜索猎聘与 BOSS 直聘（两个来源可分别启用），自动筛选并去重 |
| 个性化推荐 | 结合个人背景、求职偏好与岗位要求进行匹配评分 |
| 岗位管理 | 标记感兴趣、不合适、已投递，管理求职进度 |
| 投递链接 | 在系统默认浏览器中打开 |
| 简历方向建议 | 分析感兴趣岗位的共同要求，识别值得重点展示的项目经历 |

#### 如何设置并获取岗位

> 公开 Demo 仅模拟采集，不会访问招聘网站。桌面版或[本地运行](#本地运行与数据保存)后，即可在自己的电脑上按需采集：猎聘开箱即用；BOSS 直聘需要本机安装 Microsoft Edge 或 Google Chrome，并在专用登录窗口完成一次登录。

1. **设置求职偏好**。打开「岗位流 → 推荐设置」，填写目标职能、目标城市、包含关键词和个人背景。目标职能与包含关键词一起决定搜索词（两者都留空才会回退到默认词「产品经理」）；目标城市直接决定采集搜索的城市（猎聘自动换算成猎聘城市码，BOSS 直聘按中文城市名匹配）；个人背景帮助模型判断你与岗位的匹配程度。
2. **需要时再调采集参数**。打开「设置 → 数据管理 → 岗位采集」，可分别启用猎聘与 BOSS 直聘，调整每页数量、每关键词页数、请求间隔、单轮详情上限、备用搜索城市，以及 BOSS 直聘的本地浏览器、每词页数与单轮详情配额。参数保存在本地数据库，修改后下一次点击立即生效。
3. **首次使用 BOSS 直聘时登录一次**。在「设置 → 数据管理 → 岗位采集 → BOSS 直聘」点「打开 BOSS 登录窗口」，在弹出的专用浏览器窗口里登录（最长等待约 4 分半钟）。登录窗口使用独立专用 profile，不会启动、操作或关闭你的日常浏览器；登录一次后持久复用，后续采集无需再登录。遇到安全验证/验证码时需在该窗口内自行完成，Strata 不会绕过风控。
4. **获取最新岗位**。点击岗位流右上角的「获取最新岗位」。每次点击只采集一轮，启用的来源会依次采集。采集完成后可以分别查看新增数量和评分进度，评分失败时已入库的岗位仍会保留。没有新增时，岗位流会写明本轮搜索的词与城市、候选数量以及每条被过滤的原因；BOSS 直聘需要登录时会单独提示，并说明如何到设置里打开登录窗口。

<details>
<summary>采集参数说明</summary>

| 想调整的内容 | 位置与说明 |
| --- | --- |
| 搜索城市 | 在「推荐设置 → 目标城市」里增删即可，采集会自动使用这些城市搜索：猎聘换算成猎聘城市码（已收录北京、上海、广州、深圳、南京、杭州），BOSS 直聘按中文城市名自动匹配（部分城市可能未收录或受远程限制）；「远程」只参与岗位筛选，不作为搜索城市。 |
| 搜索词 | 「目标职能」+「包含关键词」共同作为搜索词，岗位标题还需命中其中之一。 |
| 工作经验年限 | 岗位的最低经验要求超过该值会被过滤（3 年经验可以投「3-5年」，不会投「5年以上」）。 |
| 启用开关 | 在「设置 → 数据管理 → 岗位采集」，猎聘与 BOSS 直聘可分别启用。关闭某个来源后该来源不发任何请求；两个都关闭时点击「获取最新岗位」只返回空结果。 |
| 备用搜索城市 | 当推荐设置里没有任何可搜索城市（例如只选了「远程」）时才会使用；推荐设置未收录的城市（如西安）也可在这里补搜。猎聘填猎聘城市码（多个用逗号分隔，保留开头的零）；BOSS 直聘填中文城市名或 9 位城市码。 |
| BOSS 直聘登录 | 首次在「设置 → 数据管理 → 岗位采集 → BOSS 直聘」点「打开 BOSS 登录窗口」，在专用浏览器窗口登录一次（最长等待约 4 分半钟）；登录态由专用 profile 持久复用，后续采集无需再登录。需要安全验证时在窗口内完成，Strata 不绕过风控。 |
| BOSS 直聘浏览器 | 需要本机安装 Microsoft Edge 或 Google Chrome；可在 BOSS 直聘设置里选「自动」（按 Edge → Chrome 探测）、Edge 或 Chrome。 |
| 搜索规模 | 每页数量控制猎聘单页岗位数，每关键词页数限制每个关键词的搜索页数（猎聘与 BOSS 直聘分别设置，BOSS 为 1–10）。 |
| 请求间隔 | 猎聘搜索与详情请求的最小间隔（秒），建议保留默认值以避免触发站点限流；BOSS 直聘页面节奏较慢，按自己的页面/详情延迟与配额执行。 |
| 单次采集上限 | 单轮详情页抓取上限，猎聘与 BOSS 直聘分别计数（BOSS 默认 15、最大 200）；筛选和去重后，实际新增数可能更少。 |
| 已采集过的岗位 | 已有 JD 的同一岗位不会重复入库，会计入「已采集过」。 |

> **BOSS 直聘的浏览器与隐私**：登录与采集都在 Strata 专用的浏览器 profile 中进行（桌面端位于用户数据目录的 `boss-profile/`，开发模式默认 `~/.strata/boss-profile`，可用 `STRATA_BOSS_PROFILE_DIR` 指定），不会启动、操作或关闭你的日常浏览器窗口，也不会关闭任何浏览器进程，不采集、上传或保存账号密码。仅当日常浏览器未运行（运行中或无法确认则跳过）且专用 profile 尚无 BOSS 登录态时，首次会尝试读取其 Cookies 库与 Local State，只保留 BOSS 相关域名（zhipin.com / zhipin.cn / weizhipin.com / bosszhipin.com 及子域）的 Cookie 写入专用 profile，不复制其他站点 Cookie、密码、历史或书签。`copiedLoginState=true` 仅表示复制并过滤写入成功，不保证登录立即生效；若仍提示需要登录，在专用窗口登录 zhipin.com 即可。
>
> **BOSS 直聘的已知限制**：BOSS 页面节奏慢、受上游限速与配额约束，单轮耗时可能比猎聘长；遇到安全验证/验证码需在专用窗口内完成，Strata 不会绕过风控；BOSS 搜索接口不提供发布时间等字段，相关岗位的发布时间可能缺失；页面改版也可能导致采集失败，可稍后重试、在设置里停用 BOSS 来源或更新采集器。

桌面版的采集服务随应用自动启动，无需手动运行任何命令。

</details>

**想换城市时，应该改哪里？** 直接在「推荐设置 → 目标城市」里增删，采集会自动使用这些城市搜索：猎聘换算成猎聘城市码，BOSS 直聘按中文城市名匹配。若想去的城市不在推荐设置里，猎聘可在「设置 → 数据管理 → 岗位采集 → 补充搜索城市」填猎聘城市码，BOSS 直聘可在「BOSS 直聘 → 备用搜索城市」填中文城市名或 9 位城市码。只想查看已收录的某些城市，用列表顶部的城市筛选。

#### 岗位如何推荐

1. **筛选与去重**。Strata 按上面的搜索范围获取岗位，再结合你的偏好（城市、职能、包含/排除关键词、薪资、经验和发布时间）筛选；不符合当前偏好的已采集岗位会被隐藏，岗位流会提示隐藏的数量。已经收录的同一岗位不会重复入库。
2. **评估匹配度**。模型对照个人背景、求职偏好和岗位要求，给出匹配分和理由。没有模型评分时，系统会按职能、薪资、公司和经验等条件计算规则分。
3. **根据反馈调整排序**。系统在匹配分的基础上，结合你过去对岗位的反馈调整排序。你可以查看匹配理由，再将岗位标记为「感兴趣」「不合适」或「已投递」。

## 工作台设置

点击侧边栏底部的齿轮，打开「工作台」「数据管理」「AI 设置」和「关于」。电脑上以弹窗打开，手机上全屏显示。



在「工作台」里，你可以选择显示哪些模块、指定默认首页，并决定启动时打开首页还是恢复上次的页面。布局保存在当前浏览器中，可一键恢复默认设置。

> 隐藏模块后，导航和 AI 上下文选择器会移除对应入口，访问旧链接时会回到默认首页。已保存的数据不会删除，已经开始的采集和评分任务不会中断。

### 工作模式

<table><tr><td width="52%" valign="middle">
<p>下图为三种工作模式的目标配置。日常工作默认打开项目库，个人空间从灵感库开始，求职准备则直接进入岗位流。</p>
</td><td width="48%" align="center"><a href="docs/images/settings.png"><img src="docs/images/settings.png" width="410" alt="三种工作模式的模块展示范围及默认首页"></a></td></tr></table>

### 导出数据

在「设置 → 数据管理」点击导出，下载 `strata-export-YYYYMMDD.json`。文件包含项目故事、灵感、面试问题与回答、会话与消息、岗位、反馈记录、推荐偏好和简历方向报告。

**附件原文件需要另行保存。** JSON 只记录附件名称、大小和 MIME 类型，不含模型用量或预算。回收站仍在规划中。

### 配置 AI 对话

「设置 → AI 设置」集中管理模型服务：开关、服务商、模型与预算都在这里配置，无需修改任何环境变量。「关于」可查看版本号和更新记录。

Demo 使用模拟回复。本地运行或桌面版中，在设置栏完成三步即可开启对话：

1. **添加服务商**。点「添加服务商」选一个预设（DeepSeek、OpenAI、Anthropic、Kimi、智谱、通义千问、MiniMax、硅基流动、OpenRouter、OpenCode Go 等），根地址、协议和必要的请求头会自动填好，粘贴密钥即可；也可以自定义 OpenAI 兼容或 Anthropic 协议。点「测试连通性」确认可用（密钥已保存时直接用库内密钥测试）。
2. **添加模型**。点「拉取模型列表」从服务商获取，勾选需要的模型导入——上下文窗口、最大输出等参数会自动填好，无需手工维护；个别网关不提供列表时再用「自定义模型」。
3. **选择用途并保存**。设置默认对话模型，以及岗位评分、简历报告使用的模型（不指定则跟随默认）；按需调整每日预算与超限拦截。保存后新建会话即可对话。

> 兼容性提示：OpenAI 兼容协议支持 `max_completion_tokens` 与 `max_tokens` 两种参数风格（在模型能力里切换）；Anthropic 协议的 JSON 输出依赖提示词约束，评分与报告会做稳健解析。会话按创建时的模型路由，修改默认模型不影响已有会话。

## 快速体验

**推荐方式：使用桌面版。** 当前安装包发布在本仓库的 [Releases 页面](../../releases/latest)：下载 Windows 安装包（`Strata-Setup-<版本>.exe`）或 macOS Apple Silicon 安装包（`Strata-<版本>-arm64.dmg`；示例版本 `v0.5.1`，实际以最新 Release 为准），安装后双击即可使用：数据库、本地服务与岗位采集都随应用启动，**无需安装 Docker、Node.js 或 Python，也无需配置环境变量**。没有现成安装包时，可按[构建桌面安装包](#构建桌面安装包)自行打包。

如果只想在浏览器里试用 Demo，下载并解压源码，打开仓库根目录（包含 `package.json`），在这里打开终端。以下两种启动方式任选一种。

**只想先试用**，安装 [Node.js](https://nodejs.org/) 22.12 或更高版本即可。无需数据库、Docker 或模型密钥。

在 macOS 或 Linux 终端运行

```bash
npm ci --workspace web
VITE_DEMO_MODE=true npm run build --workspace web
npm run preview --workspace web -- --host 127.0.0.1 --port 4188
```

Windows 用户在 PowerShell 中运行

```powershell
npm ci --workspace web
$env:VITE_DEMO_MODE = "true"
npm run build --workspace web
Remove-Item Env:VITE_DEMO_MODE
npm run preview --workspace web -- --host 127.0.0.1 --port 4188
```

打开 [http://127.0.0.1:4188](http://127.0.0.1:4188)。看到「公开 Demo · 虚构数据」就启动成功了。保持终端开启，按 `Ctrl+C` 停止。

Demo 使用虚构数据和模拟 AI，修改只保存在当前浏览器。点击「重置」会清除你的修改。准备长期记录时，请使用下面的方式。

## 本地运行与数据保存

> Strata 以桌面应用为主要形态（Windows / macOS）。桌面版内置 PostgreSQL、API 与岗位采集服务，安装后开箱即用；本节供需要改代码、看源码的人使用。

### 开发运行

需要 Node.js ≥ 22 与 pnpm（npm 亦可）。首次运行：

```bash
pnpm install
pnpm dev:db      # 终端 1：启动内嵌 PostgreSQL（数据在 .dev-data/pg，Ctrl+C 停止）
pnpm dev:api     # 终端 2：启动 API（127.0.0.1:3001，首次启动自动建表）
pnpm dev:web     # 终端 3：启动 Web 开发服务器
```

连接串等开发配置取自根目录 `.env`（参考 `.env.example` 复制）。岗位采集器是独立 Python 服务，开发时在 `collector/` 目录用 `uv run --with-requirements requirements.txt python service_main.py` 启动（设置 `API_BASE=http://127.0.0.1:3001`）。BOSS 直聘由采集器通过本机 Edge 或 Chrome 访问，开发时需本机安装其中之一；专用浏览器 profile 默认在 `~/.strata/boss-profile`，可用 `STRATA_BOSS_PROFILE_DIR` 指定。专用浏览器的 CDP 端口默认 9222，可用 `STRATA_BOSS_CDP_PORT` 统一调整采集与登录窗口（`config.yaml` 的 `boss.cdp_port` 只影响直接运行采集器，桌面/API 模式请用环境变量）。

- **数据保存**　数据库与附件都在 `.dev-data/`（已被 git 忽略），删除即重置；备份前先停止 `pnpm dev:db`，再整目录复制 `.dev-data/`。BOSS 直聘的专用浏览器 profile 默认在 `~/.strata/boss-profile`（可用 `STRATA_BOSS_PROFILE_DIR` 指定），删除后需重新登录一次。
- **桌面应用**　数据保存在系统用户目录：Windows 为 `%APPDATA%\strata-desktop\`（`db\` 为 PostgreSQL 数据目录、`uploads\` 附件、`boss-profile\` 为 BOSS 直聘专用浏览器 profile、`logs\` 日志、`db-credentials.json` 为本地数据库凭据）；macOS 为 `~/Library/Application Support/strata-desktop/`。安装目录零写入，升级或卸载不会删除这些数据。备份/恢复前必须先完全退出应用，再整份复制该用户数据目录，详见[备份与恢复（桌面版）](#备份与恢复桌面版)。

### 备份与恢复（桌面版）

桌面版数据默认位于以下用户数据目录，**不在安装目录里**：

- Windows：`%APPDATA%\strata-desktop\`
- macOS：`~/Library/Application Support/strata-desktop/`

目录中的 `db\`（macOS 为 `db/`）是内嵌 PostgreSQL 的整份数据目录，`uploads/` 是附件，`db-credentials.json` 保存本地数据库密码，`boss-profile\` 是 BOSS 直聘的专用浏览器 profile 与登录态。**`db` 与 `db-credentials.json` 必须成对备份和恢复**：单独恢复数据目录而换掉/丢掉凭据文件，API 会用新生成的随机密码连接原有数据库，导致无法连接；二者都完整时才能直接恢复。`boss-profile` 不是岗位数据：不备份它不影响已采集的岗位，但恢复后需要重新打开 BOSS 登录窗口登录一次。不要把数据库或备份放进安装目录（升级/卸载可能清理安装目录），也不要在 Strata 仍在运行时热拷贝 `db/`，运行中的 PostgreSQL 数据文件可能处于不一致状态。

**手动冷备份 / 恢复 / 迁移（Windows 与 macOS 通用）**

1. **完全退出 Strata**：关闭窗口并等待退出完成；必要时在 Windows 任务管理器或 macOS 活动监视器中确认没有 `Strata`、`postgres`、`strata-collector` 进程残留。不要在有进程运行时直接复制。
2. **整目录复制**：把整个 `strata-desktop` 用户数据目录复制到安全位置（例如带日期的备份文件夹/加密盘），保留 `db`、`uploads`、`db-credentials.json` 的相对位置；`logs` 可选，不带不影响恢复。
3. **恢复或迁移到新机器**：确认 Strata 已完全退出，先把现有用户数据目录改名留档，再把备份目录中的内容整体放回上述默认用户数据目录（保持 `db` 与 `db-credentials.json` 配对；若曾改过数据保存位置，放回对应位置）。之后启动 Strata，应用会自动执行数据库迁移。迁移到另一台电脑时备份里仍含本地数据库凭据，请妥善保管，勿上传公开位置。

**可选脚本 `db/backup.sh`**（macOS / Linux 终端或 Windows Git Bash）：先完全退出 Strata，再在仓库根目录执行 `bash db/backup.sh`。脚本会检测 Strata / PostgreSQL / 采集服务是否仍在运行（仍在运行则拒绝备份），然后把整个用户数据目录冷拷贝到 `~/strata-backups/strata-desktop-<时间戳>/`，并校验 `db/PG_VERSION` 与 `db-credentials.json` 均存在。可用 `STRATA_BACKUP_DIR` 指定备份输出根目录、`STRATA_DATA_DIR` 指定数据目录；脚本只做备份，恢复按上面的手动步骤整目录放回。开发数据 `.dev-data/` 请在停止 `pnpm dev:db` 后手动整目录备份。

### 本地检查

提交前可在本地运行与 CI 相同的检查：

```bash
pnpm --filter ./web lint
pnpm run typecheck
pnpm --filter ./web test
pnpm --filter ./web build
```

API 测试需要先启动 `pnpm dev:db` 并按 `.env.example` 配置 `DATABASE_URL`，然后运行 `pnpm --filter ./api test`；collector 测试用 `uv run --with-requirements collector/requirements.txt --with pytest python -m pytest collector/tests`。

### 构建桌面安装包

在 Windows 上产出 NSIS 安装包（`desktop/release/Strata-Setup-<版本>.exe`），在 macOS（Apple Silicon）上产出 dmg（`desktop/release/Strata-<版本>-arm64.dmg`）；安装包需要在对应系统或 CI 上构建（`desktop/electron-builder.yml` 已配好两个平台的目标）：

```bash
pnpm install
pnpm build:desktop    # 打包 web、api 单文件、Electron 主进程与采集 sidecar（PyInstaller 需要 uv）
pnpm dist:desktop     # electron-builder 产出安装包
```

#### 自动化工作流（CI 与发布）

- **CI**（`.github/workflows/ci.yml`）：推送到 `main`（仅相关代码路径变化时）与所有 Pull Request 会运行 lint、TypeScript 类型检查（web / api / desktop）、web 测试、web 与 desktop bundle 构建，以及 API 测试（使用 PostgreSQL service）与 collector pytest。合并前应等 CI 全绿。
- **发布**（`.github/workflows/desktop-release.yml`）：推送 `v*` tag 时触发，同时构建 Windows 与 macOS 安装包，并在最后创建（或更新）该 tag 的 **草稿 Release** 且自动生成变更说明。安装包版本号自动取自 tag（去掉前缀 `v`），无需手改版本号：

  ```bash
  git tag v0.5.1          # 示例：按要发布的版本替换；版本号取自 tag（去掉前缀 v）
  git push origin v0.5.1
  ```

  等 Actions 跑完后到本仓库的 Releases 检查草稿里的安装包，确认无误后点击 Publish release 正式发布。也可在 Actions 页面选择该工作流手动运行（Branch/Tag 必须选对应的 `v*` tag）；如果该 tag 的 Release 已存在，重跑会把新产物覆盖上传。工作流会用 tag 自动同步安装包与 `package.json` 版本，无需手改版本号。公共 arm64 runner 排队 15 分钟未分配到机器而被取消时，`release-auto-requeue.yml` 会自动重跑失败的 macOS job（最多 12 次），真实构建失败不会自动重试。

- 产物：
  - Windows x64：`Strata-Setup-<版本>.exe`（`windows-latest`）
  - macOS Apple Silicon（arm64）：`Strata-<版本>-arm64.dmg`（`macos-26`，原生 arm64）

- 未配置签名密钥时：macOS 包做 ad-hoc 签名（未公证），首次打开会提示无法验证开发者，请到「系统设置 → 隐私与安全性」点「仍要打开」，或在终端执行 `xattr -dr com.apple.quarantine /Applications/Strata.app`；Windows 未签名时 SmartScreen 会提示「未知发布者」，选择「仍要运行」。
- 想给 macOS 正式的 Developer ID 签名与公证：在仓库 Settings → Secrets and variables → Actions 添加 `MAC_CSC_LINK`（base64 的 `.p12` 证书）、`MAC_CSC_KEY_PASSWORD`，以及可选公证凭据 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`；工作流会自动改用证书签名并公证。
- macOS 安装包仅提供 Apple Silicon（arm64）原生版本，不提供 Intel（x64）版本。GitHub 公共 arm64 runner 容量紧张时，排队约 15 分钟仍无机器会被取消；配套的 `release-auto-requeue.yml` 仅在 macOS job 未分配 runner、零步骤被取消时自动重跑失败的 job（最多 12 次，约 3 小时），真正的构建失败不会自动重试。

国内网络本地构建建议先设置镜像：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`、`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`（GitHub Actions 上不要设置这些镜像）。

## 技术方案

Strata 面向个人使用。Web 和 API 放在同一个 pnpm 工作区，岗位采集器独立运行。本地与桌面形态由内嵌 PostgreSQL（embedded-postgres）提供数据库，Hono API 同时托管静态页面与 `/api`；桌面应用（Electron，`desktop/`）负责编排数据库、API 与采集服务，外部链接（投递链接等）交给系统默认浏览器打开。

| 想改什么 | 当前实现 | 从哪里开始 |
| --- | --- | --- |
| 页面、导航和主题 | React、TypeScript、Vite、Tailwind CSS、shadcn/ui | `web/src/App.tsx`、`web/src/pages/`、`web/src/index.css` |
| 灵感编辑与保存 | Tiptap 富文本编辑器，前端调用灵感接口 | `web/src/components/inspiration/`、`api/src/routes/inspirations.ts` |
| 新增或修改接口 | Node.js、Hono、Zod | `api/src/index.ts`、`api/src/routes/` |
| 字段、关联和附件 | PostgreSQL（embedded-postgres 内嵌运行）与 Drizzle ORM，数据目录在系统用户目录或 `.dev-data/` | `db/schema.ts`、`api/drizzle/`、`api/src/storage.ts` |
| 模型接入与成本 | 服务商预设、模型目录、流式对话、上下文选择、价格与预算检查 | `api/src/ai/` 下的 `modelCatalog.ts`、`chat.ts`、`context.ts`、`pricing.ts`、`budget.ts`；`web/src/lib/providerPresets.ts` |
| 岗位来源与评分 | Python 3.12、HTTPX、YAML 与 CDP 浏览器自动化负责采集（猎聘 + BOSS 直聘），后端执行评分 | `collector/config.yaml`、`collector/src/sources/`、`api/src/scoring.ts`、`api/src/llm/scorer.ts` |
| 部署与访问 | Electron 桌面应用、内嵌 PostgreSQL、pnpm 工作区 | `desktop/`、`.env.example` |

## 版本演进

### 从 NextCareer 到 Strata

| 维度 | NextCareer · 求职工作台 | Strata · 个人职业资产工作台 |
| --- | --- | --- |
| 核心目标 | 找到下一份工作 | 持续积累可复用的职业资产 |
| 使用周期 | 求职期间 | 整个职业生涯 |
| 使用频率 | 求职阶段集中使用 | 随手记录，定期回顾 |
| 核心资产 | 岗位、简历、投递记录 | 项目经历、判断依据、专业知识与能力 |
| 主要场景 | 找工作、准备面试 | 日常记录、项目复盘、绩效总结、职业探索与求职 |
| 求职结束后 | 投递和筛选需求减少 | 继续记录新项目，复用过去的经验 |

## 未来规划

Strata 帮助我们记录过去。接下来，我们希望它能帮助我们理解过去，发现未来。

### 01｜个性化岗位推荐

**过去的经历，是否应该决定未来的职业方向？**

资深金融从业者可能想进入互联网行业，数据分析师也可能想转向产品设计。

只看履历相似度，系统容易反复推荐用户做过的工作，遗漏他们真正想尝试的机会。

Strata 需要理解三个问题。

- **我想做什么？** 职业兴趣、业务方向、工作内容与长期发展诉求。
- **我能做什么？** 过往经历、专业能力与可迁移的经验。
- **我还可以做什么？** 那些尚未主动搜索，却值得进一步探索的职业机会。

| | 胜任程度高 | 胜任程度低 |
|---|---|---|
| **职业意愿高** | 优先推荐，重点关注 | 潜力机会，保留探索空间 |
| **职业意愿低** | 降低推荐优先级 | 暂不推荐 |

#### 技术探索方向

| 研究方向 | 希望解决的问题 |
|---|---|
| 用户画像 | 如何区分过往经历、当前能力与未来意愿？ |
| 多通道召回 | 如何发现岗位名称之外的潜在机会？ |
| 岗位语义理解 | 如何识别实际职责、业务阶段和能力要求？ |
| 匹配与排序 | 如何平衡职业意愿、胜任程度与探索价值？ |
| 反馈学习 | 如何理解用户感兴趣或拒绝一个岗位的真实原因？ |
| 推荐评测 | 如何通过独立测试集验证推荐效果？ |

我们将持续比较规则匹配、Embedding 语义召回、LLM 评分及结构化特征排序等技术方案，在推荐质量、可解释性和运行成本之间寻找平衡。

**我们希望，过去的经历能够帮助你发现更多可能，而不会成为限制未来的边界。**

### 02｜个人职业发展 Agent

**如果 AI 能够读懂你过去积累的经历，它还能为你做些什么？**

项目结束几个月后，你可能还记得成果，却忘了当时如何克服困难、权衡方案、做出关键判断。

而这些细节，往往最能体现一个人的专业能力。

我们希望 AI 能围绕用户目标主动检索资料、核对证据，发现信息缺口时再追问。

#### 项目复盘

> 帮我复盘一下去年做的生成式推荐项目。

Agent 可以查阅项目记录、相关附件、灵感与历史对话，重新梳理项目背景、方案取舍和关键成果。

遇到数据冲突或决策依据缺失时，先查证再追问，最终形成有据可查、体现个人贡献与思考过程的复盘。

#### 年终总结

> 帮我整理这一年的工作成果，看看我在哪些方面获得了成长。

Agent 可对照工作目标，梳理全年项目与阶段记录，归纳个人贡献、成果和能力变化，标出待补材料，生成总结初稿。

#### 岗位深度研究（探索中）

> 研究一下这个岗位，结合我的经历，判断它是否值得投递。

Agent 可以结合岗位 JD、公司公开信息、行业资料及个人项目经历，分析实际工作内容、个人匹配程度、潜在风险和需要进一步确认的问题。
