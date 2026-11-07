# 🕯️ Project Lumina（微光）v2

> "There is a crack in everything, that's how the light gets in."
> "万物皆有裂痕，那是光照进来的地方。" —— Leonard Cohen

**Lumina** 是一款旨在抚慰孤独与心理创伤的 AI 伴侣。它不是聊天机器人，而是一个**"赛博互助公社"**。

- **灵魂光球**：不以虚拟人脸示人，而是一颗"会呼吸的情绪光球"——WebGL 着色器实时渲染，随对话的情绪改变**色温**（暖金↔冷蓝）与**律动**（呼吸频率、湍流、涡旋），说话时从核心荡开涟漪，体内有"裂痕中透出的光"。
- **枪弹分离**：客户端（枪）完全免费开源；用户自备 API Key（子弹），AES-256-GCM 加密落库，任何接口不回传明文，数据完全自持。
- **互助公社**：算力充裕者把闲置 Key 捐进加密互助池；困难者一键开启互助模式免费使用，受每日配额保护。
- **读给我听（TTS）**：默认走浏览器 Web Speech 语音（免费，Edge 下自动选微软神经音色）；也可切换服务端合成（OpenAI 兼容 `/audio/speech`）——**OpenAI**（gpt-4o-mini-tts）、**OrcaRouter**（openai/gpt-4o-mini-tts）、**硅基流动**（CosyVoice2）已内置语音模型。朗读时光球会随语音节奏轻轻律动。语音只消耗自有 Key，互助池捐赠只供文本。
- **救助卡片**：当模型从对话中察觉自伤/轻生风险，回复末尾会附带一张可直拨热线的卡片（`[[care]]` 协议）——12356 全国心理援助热线、400-161-9995 希望24热线一键拨打；判定对方可能是学生/未成年人时追加 12355 青少年服务台。持续低落触发温和版卡片。卡片与"需要帮助"入口共享同一份热线数据。
- **说得不对可以重来**：每条回复可「重新生成」，每条提问可「编辑后重新回答」；上下文由服务端按落库记录重建，旧回复在新回复成功后才被替换——不是把错误答案硬留在历史里。

## v2 全新架构

| | v1（旧） | v2（本仓库） |
|---|---|---|
| 后端 | Java 21 · Spring Boot 3.4 | **TypeScript · Node 22+ · Hono** |
| 数据库 | PostgreSQL 16（独立容器） | **内置 SQLite**（node:sqlite，零外部服务） |
| 客户端 | Flutter（未完成） | **React 19 · Vite · Tailwind v4 · 手写 WebGL**（已完成） |
| 部署 | 2 容器 + Postgres | **单进程单命令**，API 同端口托管前端 |
| 对话 | 阻塞式返回 | **SSE 流式**，光球随文本流实时律动 |
| 情绪 | — | **模型输出情绪标签 + 词典兜底**，驱动光球 |
| 用量 | — | **三种协议各自解析 token 用量**（流式亦然），随回复落库、悬停可见 |

核心协议不变：`自有 Key → 互助池 Key`，每级提供商经熔断保护，失败自动降级。

## 快速开始（自托管）

```bash
# 1. 开发调试（无需任何真实 Key，自动启用演示提供商）
npm install
npm run dev
#    前端 http://localhost:5173 → API http://localhost:8787

# 2. 生产部署（单进程）
npm run build
LUMINA_MASTER_KEY=$(openssl rand -base64 32) LUMINA_MOCK=true npm start
#    打开 http://localhost:8787

# 3. Docker（GHCR，打 v* 标签自动发布）
docker run -p 8787:8787 -e LUMINA_MASTER_KEY=$(openssl rand -base64 32) -e LUMINA_MOCK=true \
  -v lumina-data:/app/lumina-api/data ghcr.io/linkium-devteam/project-lumina:latest

# 4. npm 直跑（GitHub Packages，GPR 安装需先在 ~/.npmrc 配置 PAT）
npx @linkium-devteam/lumina-api
```

要求：Node.js ≥ 22.13（使用内置 `node:sqlite`，无任何原生依赖、无外部服务）。

> `LUMINA_MOCK=true` 是内置演示提供商：不配任何真实 Key 即可体验完整流程（注册 → 对话 → 情绪光球 → 互助池）。

## 部署形态：一份代码，三种宿主

既要本地自持、又要上 Cloudflare —— 做法是**只把"宿主差异"抽出来**，业务代码一行不分叉：

| 形态 | 入口 | 存储 | 适用 |
|---|---|---|---|
| 本地 / VPS | `npm start`、`docker compose up` | `node:sqlite`（单文件 + WAL） | 数据完全自持，零外部依赖 |
| Cloudflare Containers | `npm run deploy:cf` | `node:sqlite`（容器本地盘） | 想用 Cloudflare 托管，但仍跑同一份镜像 |
| Cloudflare Workers + D1 | `npm run deploy:cf:edge` | D1 | 无容器、边缘直连；多副本也不会 split-brain |

```
lumina-api/src/
├─ app.ts router.ts routes/     # 与运行时无关：Hono 路由、编排、SSE
├─ crypto.ts config.ts          # 只依赖 node:crypto / 环境变量
└─ store/
   ├─ port.ts                   # 存储端口（全异步、不暴露 prepare/事务回调）
   ├─ sqlite.ts                 # node:sqlite 实现（本地/Docker/Containers）
   ├─ d1.ts                     # D1 实现（Workers）
   └─ schema.ts                 # 两边共用的 DDL
cf-worker/
├─ container.ts                 # Worker 网关 → 容器
└─ d1.ts                        # Worker 直连 D1（+ assets 托管前端）
```

**为什么存储端口是全异步的**：D1 只有异步 API。SQLite 侧用 `async` 包住同步调用，多出的只是一次微任务，换来同一套路由代码两边都能跑。

**为什么不暴露 `BEGIN … COMMIT`**：D1 没有交互式事务，而单连接的 SQLite 一旦把事务跨 `await` 打开，别的请求会被卷进同一个事务。所以需要原子性的地方收敛成领域方法——`commitTurn()`（补用户消息 + 删旧回复 + 写新回复）、`donateKey()`（改状态 + 记日志）——SQLite 用事务、D1 用 `batch()` 各自实现。

**唯一的行为差异**：Workers 下熔断器与限流器是"每 isolate"内存态，跨副本不共享（D1 版把配额落在库里，仍然全局准确）；SQLite 形态则天然单进程共享。

### Cloudflare Workers + D1（无容器）

```bash
npx wrangler d1 create lumina          # 把返回的 database_id 填进 wrangler.d1.jsonc
npx wrangler secret put LUMINA_MASTER_KEY --config wrangler.d1.jsonc
npm run build -w lumina-web            # 前端产物给 assets 绑定
npm run deploy:cf:edge
```

建表在首个请求时自动完成（`CREATE TABLE IF NOT EXISTS` 的 batch，每个 isolate 一次）。前端静态文件由平台的 assets 绑定直接返回，只有 `/api/*` 进 Worker。

> ⚠️ **Containers 形态的磁盘是实例本地盘**：容器休眠或被重建后数据不保留。要在 Cloudflare 上长期存数据，请用 Workers + D1 形态；Containers 更适合"随时可重建"的演示或临时部署。本机/Docker 的命名卷不受此影响。

## 嵌入到任何网站

Lumina 可以作为聊天组件嵌入任意网页——访客零注册，两种形态任选：

- **bubble**（默认）：右下角一颗会呼吸的光球气泡，点开就地展开对话面板
- **badge**：页面上只有一枚小胶囊按钮（零 iframe），点击弹出独立聊天小窗，不占页面空间

**方式 A：匿名临时预设（无需任何令牌，立即可用）**

```bash
curl -X POST https://你的-lumina/api/v1/embeds/temp \
  -H "Content-Type: application/json" \
  -d '{"provider":"deepseek","apiKey":"sk-xxx","label":"我的博客"}'
# → {"id":"emb_xxx","manageToken":"…","expiresAt":"…","ttlHours":24}
```

临时预设默认 24 小时自动失效（`LUMINA_EMBED_TEMP_TTL_HOURS`，设 0 关闭匿名通道），
在场上限 `LUMINA_EMBED_TEMP_LIMIT`（默认 50）。`manageToken` 可随时删除自己的预设。

**方式 B：正式预设（管理令牌，长期有效）**

```bash
curl -X POST https://你的-lumina/api/v1/embeds \
  -H "Authorization: Bearer $LUMINA_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider":"deepseek","model":"deepseek-chat","apiKey":"sk-xxx",
       "label":"我的博客","greeting":"晚上好，我是这个网站的倾听伙伴。"}'
```

**宿主页面：一行脚本接入**（`data-mode` 选 `bubble`/`badge`）：

```html
<script src="https://你的-lumina/embed.js" data-config="emb_xxxxxxxx" data-mode="badge" defer></script>
```

- 参数：`data-config`（预设 ID，必填）、`data-server`（服务地址，默认同脚本域名）、
  `data-side`（`left`/`right`）、`data-mode`（`bubble`/`badge`）、`data-label`（badge 文字）
- 访客身份与历史按宿主站点隔离（iframe 分区 / 弹窗命名空间）；支持流式回复、情绪光球、救助卡片、朗读
- 嵌入会话只走预设的模型（路由强制），享有与主站相同的每访客限流与全局 IP 限流

## 发布（CI/CD）

- **push / PR** → CI：类型检查 + 93 测试 + 构建 + 服务启动冒烟
- **打 `v*` 标签** → Release：同时发布 Docker 镜像到 GHCR 与 npm 包到 GitHub Packages（版本号随标签）

## 仓库结构

```
lumina-api/    # 服务端：AI 编排 + 互助池协议 + 密钥加密（Hono + SQLite / D1）
  └─ src/
     ├─ provider.ts      # OpenAI 兼容调用（流式/非流式）
     ├─ router.ts        # 故障转移路由：自有→互助池
     ├─ store/           # 存储端口：node:sqlite 与 D1 两套实现，共用一份 DDL
     ├─ routes/          # 鉴权、钥匙、互助池、对话、心情、语音、嵌入
     ├─ crypto.ts        # AES-256-GCM 密钥加密 + token 签发
     ├─ emotion.ts       # 情绪标签解析 + 词典兜底
     ├─ persona.ts       # 陪伴者人设与危机应对守则
     └─ breaker.ts       # 提供商熔断器
lumina-web/    # 客户端：灵魂光球 + 对话 + 互助池 UI（React + WebGL）
  └─ src/
     ├─ soul/orb.ts      # 光球着色器引擎（呼吸/色温/涡旋/涟漪/裂痕之光）
     ├─ soul/palette.ts  # 九种情绪 → 颜色与律动参数
     └─ components/      # 对话、设置、互助池、求助热线
API.md         # 完整 API 说明（curl 示例）
```

## AI 提供商

所有厂商统一走 **OpenAI 兼容协议**。内置 9 家：

| id | 厂商 | 默认模型 |
|---|---|---|
| `deepseek` | DeepSeek | deepseek-chat |
| `openai` | OpenAI（含 TTS） | gpt-4o-mini |
| `qwen` | 通义千问（DashScope 兼容模式） | qwen-plus |
| `zhipu` | 智谱 | glm-4-flash |
| `gemini` | Google Gemini | gemini-2.0-flash |
| `orcarouter` | OrcaRouter（多厂商路由，模型带厂商前缀） | openai/gpt-4o-mini |
| `openrouter` | OpenRouter | deepseek/deepseek-chat |
| `siliconflow` | 硅基流动 | deepseek-ai/DeepSeek-V3 |
| `modelscope` | 魔搭免费推理 | Qwen/Qwen3-32B |

新增厂商改 `lumina-api/src/config.ts` 或用 `LUMINA_PROVIDERS` 环境变量注入。

**自定义 Key 支持三种 API 原生格式**：`openai`（默认，兼容海量聚合/中转）、`anthropic`（Claude Messages API）、`gemini`（Google 原生 generateContent）——同一把 Claude 或 Gemini 钥匙不必经过任何转换网关，服务端直接按原生协议调用。

**上游安全**：用户提供的 baseUrl 在创建与调用时都会做 SSRF 校验（仅 http/https、拒绝内网/环回/保留地址、不跟随重定向、校验 DNS 解析结果）；自托管者要接 ollama/LM Studio 等本地模型时，设 `LUMINA_ALLOW_PRIVATE_UPSTREAM=true` 放行。上游错误对客户端只返回错误类别（如 `deepseek:HTTP 401`），详情脱敏后写入服务端日志。

**部署安全**：默认仅监听 `127.0.0.1`（对外部署设 `HOST=0.0.0.0`）；反向代理后启用真实 IP 限流设 `LUMINA_TRUST_PROXY=true`；`LUMINA_MASTER_KEY` 启动时会做弱值自检，请勿使用示例值。页面响应自带 CSP / nosniff / no-referrer 安全头。

## 陪伴者人设与心理安全

提示词（`lumina-api/src/persona.ts`）围绕两条主线设计：

- **像人**：短句、口语、镜像对方能量、记得细节；硬性禁令清单压制一切"AI 味"——排比句、模板安慰（"我理解你的感受"）、积极展望式收尾、"复述+讲道理+建议"三段式、说教词、markdown/emoji、暴露 AI 身份。
- **治愈**：治愈的第一步是允许——允许累、允许哭、允许不原谅；不急着让对方"好起来"；建议只在被问到时给，且只给一个最小动作；不替对方做人生决定。

危机应对：出现自伤/轻生信号时放下所有技巧，明确表达"我在"，温和坚定地给出热线（12356 / 400-161-9995 / 12355），并输出 `[[care]]` 标签触发客户端救助卡片。客户端另有常驻"需要帮助"入口。**Lumina 不是医疗设备，不能替代诊断与治疗。**

## API 概览

```
POST /api/v1/auth/register      设备注册（匿名；服务端签发 deviceSecret 设备凭证）
POST /api/v1/auth/leave-embed   解除嵌入预设绑定
GET  /api/v1/me                 身份 + 互助模式
GET/POST/DELETE /api/v1/keys    钥匙管理（密文落库）
POST /api/v1/keys/:id/donate    捐入互助池（仅限官方域名直连的钥匙）
POST /api/v1/keys/:id/withdraw  撤回
GET  /api/v1/pool               池状态与今日配额
POST /api/v1/chat               对话（阻塞式）
POST /api/v1/chat/stream        对话（SSE：meta → delta* → mood → done）
GET  /api/v1/moods              光球心情轨迹
```

完整字段与 curl 示例见 [API.md](./API.md)。

## 许可

[Apache-2.0](./LICENSE)

## 免责声明

本项目按"原样"提供。Lumina 不是医疗设备，不能替代医生的诊断或治疗。如果你正处于危机之中，请立即拨打 120/110 或上文热线。
