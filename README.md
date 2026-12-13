![青绿山峦](docs/images/banner.png)

# Strata 跬步

*不积跬步，无以至千里。*

**个人职业资产积累与管理工作台**

Strata 是一个面向长期职业发展的个人工作台，帮助你记录工作经历、沉淀专业思考、积累个人能力，让每一次实践与思考都能成为未来可以复用的资产。

[功能介绍](#功能介绍) · [岗位流](#岗位流) · [工作台设置](#工作台设置) · [快速体验](#快速体验) · [私有部署](#私有部署与数据保存) · [配置 AI](#配置-ai-对话) · [技术方案](#技术方案) · [版本演进](#版本演进) · [未来规划](#未来规划)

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
| 岗位采集 | 按需搜索猎聘，自动筛选并去重 |
| 个性化推荐 | 结合个人背景、求职偏好与岗位要求进行匹配评分 |
| 岗位管理 | 标记感兴趣、不合适、已投递，管理求职进度 |
| 简历方向建议 | 分析感兴趣岗位的共同要求，识别值得重点展示的项目经历 |

#### 如何设置并获取岗位

> 公开 Demo 仅模拟采集，不会访问招聘网站。完成[私有部署](#私有部署与数据保存)后，即可在自己的电脑上按需采集。

1. **设置求职偏好**。打开「岗位流 → 推荐设置」，填写目标职能、意向城市和个人背景。目标职能决定搜索关键词，个人背景帮助模型判断你与岗位的匹配程度。
2. **确认搜索城市**。首次使用时，展开下方配置，将示例保存到本地。示例只从猎聘搜索北京和上海的岗位，可按需修改城市。
3. **获取最新岗位**。点击岗位流右上角的「获取最新岗位」。每次点击只采集一轮。采集完成后可以分别查看新增数量和评分进度，评分失败时已入库的岗位仍会保留。

<details>
<summary>猎聘采集配置（城市、搜索页数与请求间隔）</summary>

在项目的 `collector` 目录下新建 `config.local.yaml`，粘贴以下完整配置。如果文件已存在，请先备份再调整。个人配置会整份替代默认配置，只保存在本地，无需提交到 GitHub。

```yaml
liepin:
  enabled: true
  cities: ["010", "020"]
  page_size: 40
  max_pages_per_keyword: 3

rate_limit:
  search_interval_sec: 2
  detail_interval_sec: 4
  detail_cap_per_run: 100
```

| 想调整的内容 | 修改方法 |
| --- | --- |
| 搜索城市 | 北京为 `"010"`，上海为 `"020"`。只看上海时填写 `cities: ["020"]`，保留引号和开头的零。 |
| 搜索规模 | `page_size` 控制每页请求的岗位数，`max_pages_per_keyword` 限制每个关键词的搜索页数。 |
| 请求间隔 | `search_interval_sec` 和 `detail_interval_sec` 分别控制搜索和详情请求的间隔，单位为秒，建议保留示例值。 |
| 单次采集上限 | `detail_cap_per_run` 限制每轮读取的详情页数量。筛选和去重后，实际新增数可能更少。 |

保存后再次点击「获取最新岗位」即可使用新配置，无需重新构建镜像。

</details>

**想换城市时，应该改哪里？** 如果只想看看已收录的北京岗位，用列表顶部的城市筛选即可。若希望今后也从北京寻找机会，请在猎聘配置中加入北京的城市码，并在「推荐设置」里把北京加入意向城市。

#### 岗位如何推荐

1. **筛选与去重**。Strata 根据目标职能和搜索城市获取岗位，再结合你的偏好筛选。已经收录的同一岗位不会重复入库。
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

「设置 → AI 设置」显示当前服务商、模型和历史记录策略。「关于」可查看版本号和更新记录。

Demo 使用模拟回复。要接入真实模型，请先完成[私有部署](#私有部署与数据保存)，再修改服务端配置。新会话可以选择模型，已有会话沿用原模型。岗位评分和简历方向建议始终使用默认配置。

<details>
<summary>配置单个模型</summary>

准备服务商提供的 **API 地址、模型 ID 和密钥**。在项目根目录的 `.env` 中修改以下四项，保存后运行 `docker compose up -d`。

```dotenv
AI_CHAT_ENABLED=true
MOONSHOT_BASE_URL=https://api.moonshot.cn/v1
MOONSHOT_MODEL=kimi-k3.1-pro
MOONSHOT_API_KEY=替换为你自己的密钥
```

上面是项目自带的示例。**也可以接入其他兼容服务**，把地址、模型 ID 和密钥一起换掉，保留左侧变量名。当前网页仍通过 `MOONSHOT_API_KEY` 判断默认凭据是否已配置，仅填写额外模型的密钥无法启用聊天入口。

- **接口兼容性**　地址填到服务商的 API 根路径（如 `/v1`），程序会追加 `/chat/completions`。默认模型需支持 Bearer 鉴权、流式回复、用量统计、`max_completion_tokens` 和 `reasoning_effort: low`。换默认服务前，也要核对评分和简历报告所需能力。

使用模板中的默认模型时，价格已预填。更换模型时，请按「配置多个模型」的第 2、3 步补齐价格并传入容器，无需添加额外密钥。运行 `docker compose up -d` 后，在 AI 助手中新建会话，发送一条消息验证回复。

</details>

<details>
<summary>配置多个模型</summary>

先按「配置单个模型」设置默认模型，再添加其他模型。以下用 `model-x` 占位，请替换为实际模型信息。

**1. 在 `.env` 中添加模型。** 目录必须写成单行 JSON。`apiKeyEnv` 填密钥的变量名。继续添加时，在数组内追加对象，每个模型的 `id` 和 `model` 都不能与已有条目重复。

```dotenv
EXTRA_API_KEY=替换为第二个模型的密钥
AI_CHAT_MODEL_CATALOG_JSON='[{"id":"extra-x","label":"模型 X","provider":"example","model":"model-x","baseUrl":"https://api.example.com/v1","apiKeyEnv":"EXTRA_API_KEY","enabled":true,"maxCompletionTokens":2000,"capabilities":{"streaming":true,"usage":true,"reasoning":false,"jsonSchema":false}}]'
```

**2. 补齐价格。** 用模型 ID 生成变量名，将字母转大写、非字母数字字符换成下划线。例如 `model-x` 对应 `MODEL_X`。下面五行依次表示输入、输出、缓存命中、5 分钟缓存写入和 1 小时缓存写入。将空值填成服务商实际价格，单位为人民币元／百万 Token，免费项填 `0`。

```dotenv
AI_PRICE_MODEL_X_INPUT_CNY_PER_MTOK=
AI_PRICE_MODEL_X_OUTPUT_CNY_PER_MTOK=
AI_PRICE_MODEL_X_CACHE_HIT_CNY_PER_MTOK=
AI_PRICE_MODEL_X_CACHE_WRITE_5M_CNY_PER_MTOK=
AI_PRICE_MODEL_X_CACHE_WRITE_1H_CNY_PER_MTOK=
```

**3. 让 API 容器读取新增变量。** 当前 Compose 文件已传入默认配置和模型目录。把以下新增项合并到 `docker-compose.yml` 已有的 `services.api.environment` 下，保留原有各项。只更换默认模型时省略第一行。

```yaml
EXTRA_API_KEY: ${EXTRA_API_KEY}
AI_PRICE_MODEL_X_INPUT_CNY_PER_MTOK: ${AI_PRICE_MODEL_X_INPUT_CNY_PER_MTOK}
AI_PRICE_MODEL_X_OUTPUT_CNY_PER_MTOK: ${AI_PRICE_MODEL_X_OUTPUT_CNY_PER_MTOK}
AI_PRICE_MODEL_X_CACHE_HIT_CNY_PER_MTOK: ${AI_PRICE_MODEL_X_CACHE_HIT_CNY_PER_MTOK}
AI_PRICE_MODEL_X_CACHE_WRITE_5M_CNY_PER_MTOK: ${AI_PRICE_MODEL_X_CACHE_WRITE_5M_CNY_PER_MTOK}
AI_PRICE_MODEL_X_CACHE_WRITE_1H_CNY_PER_MTOK: ${AI_PRICE_MODEL_X_CACHE_WRITE_1H_CNY_PER_MTOK}
```

**4. 验证。** 运行 `docker compose up -d`，刷新网页，点击 AI 助手的「新建会话」。如果只有默认模型，检查目录 JSON 和重复 ID。如果模型置灰，按页面提示核对密钥、价格和流式能力。最后发送一条短消息，确认能正常收到回复。

</details>

## 快速体验

下载并解压源码，打开包含 `package.json` 和 `docker-compose.yml` 的文件夹，在这里打开终端。以下两种启动方式任选一种。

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

## 私有部署与数据保存

安装并启动 [Docker Desktop](https://www.docker.com/products/docker-desktop/)，或使用已安装 Docker Compose 的 Docker 环境。数据库会随应用一起启动，无需单独安装。

1. 在项目根目录复制一份 `.env.example`，将副本命名为 `.env`。已有配置时直接编辑，避免覆盖。
2. 用文本编辑器打开 `.env`，修改下表中的值并保存。
3. 在项目根目录运行启动命令。

| 配置项 | 填什么 |
| --- | --- |
| `AUTH_USER` | 浏览器登录用户名，自行设置。 |
| `AUTH_PASS` | 浏览器登录密码，替换模板中的示例值。 |
| `DB_PASSWORD` | 数据库专用密码，建议使用随机长字母数字串，与登录密码分开。 |
| `MOONSHOT_API_KEY` | 暂时不用 AI 时清空示例值，保留 `MOONSHOT_API_KEY=`。 |

```bash
docker compose up -d --build
```

打开 [http://localhost](http://localhost)，输入刚才设置的 `AUTH_USER` 和 `AUTH_PASS`。首次启动时数据库会自动建表。首次打开岗位流时列表为空，请参照[如何设置并获取岗位](#如何设置并获取岗位)完成首次采集。

- **停止与重启**　运行 `docker compose stop` 停止，运行 `docker compose start` 重新打开。数据库和附件保存在 Docker 数据卷中，请勿删除数据卷。
- **网页打不开**　先运行 `docker compose ps` 查看服务状态。若 80 端口被占用，在 `.env` 中设置 `WEB_PORT=8080`，运行 `docker compose up -d`，再访问 [http://localhost:8080](http://localhost:8080)。若返回 403，检查本机 Docker 网关是否在 [Nginx 访问名单](web/nginx.private.conf)内。

## 技术方案

Strata 面向个人使用。Web 和 API 放在同一个 npm 工作区，岗位采集器独立运行。私有部署由 Docker Compose 启动 Web、API、PostgreSQL 和采集服务。浏览器通过 Nginx 访问页面及 `/api`，由后端统一处理数据读写和模型调用。

| 想改什么 | 当前实现 | 从哪里开始 |
| --- | --- | --- |
| 页面、导航和主题 | React、TypeScript、Vite、Tailwind CSS、shadcn/ui | `web/src/App.tsx`、`web/src/pages/`、`web/src/index.css` |
| 灵感编辑与保存 | Tiptap 富文本编辑器，前端调用灵感接口 | `web/src/components/inspiration/`、`api/src/routes/inspirations.ts` |
| 新增或修改接口 | Node.js、Hono、Zod | `api/src/index.ts`、`api/src/routes/` |
| 字段、关联和附件 | PostgreSQL 16 与 Drizzle ORM，数据库和附件分别使用持久卷 | `db/schema.ts`、`api/drizzle/`、`api/src/storage.ts` |
| 模型接入与成本 | 模型目录、流式对话、上下文选择、价格与预算检查 | `api/src/ai/` 下的 `modelCatalog.ts`、`chat.ts`、`context.ts`、`pricing.ts`、`budget.ts` |
| 岗位来源与评分 | Python 3.12、HTTPX、YAML 负责采集，后端执行评分 | `collector/config.yaml`、`collector/src/sources/`、`api/src/scoring.ts`、`api/src/llm/scorer.ts` |
| 部署与访问 | Docker Compose、Nginx、Basic Auth | `docker-compose.yml`、`web/nginx.private.conf`、`.env.example` |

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
