# Lumina API v2 调用说明

- **Base URL**: `http://localhost:8787`（自托管默认端口）
- **接口前缀**: `/api/v1`
- **鉴权**: 注册返回的 token 放入请求头 `Authorization: Bearer <token>`
- **响应包装**: 所有接口返回统一结构

```json
{
  "success": true,
  "code": "OK",
  "message": null,
  "data": { }
}
```

`success=false` 时，`code` 为错误码（`BAD_REQUEST` / `UNAUTHORIZED` / `DEVICE_AUTH_FAILED` / `CONFLICT` / `RATE_LIMITED` / `PAYLOAD_TOO_LARGE`（请求体 >64KB）/ `PROVIDER_UNAVAILABLE` / `UPSTREAM_ERROR` …），`message` 为人类可读信息。上游失败详情不会回传客户端（只回 `provider:类别`，如 `deepseek:HTTP 401`），详见服务端日志。

---

## 1. 设备注册

匿名注册，`deviceId` 由客户端生成并妥善保管（uuid 即可）。**首次注册由服务端签发 `deviceSecret` 设备凭证**（也可自备，16~512 字符），客户端必须与 deviceId 一起保存；同一 `deviceId` 再次注册必须携带匹配的 `deviceSecret`，否则返回 401 `DEVICE_AUTH_FAILED`，不会重发 token。

```bash
# 首次注册
curl -X POST http://localhost:8787/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"deviceId": "my-device-001", "nickname": "夜行者"}'
```

```json
{
  "success": true, "code": "OK", "message": null,
  "data": {
    "userId": 1,
    "token": "1.xxxx.yyyy",
    "user": { "id": 1, "nickname": "夜行者", "createdAt": "2026-10-04T14:00:00.000Z" },
    "deviceId": "my-device-001",
    "deviceSecret": "……（仅此一次返回，妥善保存）"
  }
}
```

```bash
# 再次注册（如 token 丢失）：必须带回 deviceSecret
curl -X POST http://localhost:8787/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"deviceId": "my-device-001", "deviceSecret": "……"}'
```

建议：`TOKEN="1.xxxx.yyyy"`

### 身份与互助模式

```bash
curl http://localhost:8787/api/v1/me -H "Authorization: Bearer $TOKEN"
curl -X POST http://localhost:8787/api/v1/auth/aid-mode \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"enabled": true}'
# 解除嵌入预设绑定（恢复自有 Key / 互助池路由）
curl -X POST http://localhost:8787/api/v1/auth/leave-embed -H "Authorization: Bearer $TOKEN"
```

## 2. 添加自有 API Key（"装子弹"）

```bash
curl -X POST http://localhost:8787/api/v1/keys \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"provider": "deepseek", "model": "deepseek-chat", "apiKey": "sk-xxxx", "label": "主力"}'
```

- `provider`：`deepseek` / `qwen` / `zhipu` / `gemini` / `orcarouter` / `openrouter` / `siliconflow` / `modelscope` / `custom`
- `custom` 时必填 `baseUrl` 与 `model`，可选 `format`：
  - `openai`（默认）：OpenAI 兼容 `/chat/completions`（绝大多数厂商与聚合路由）
  - `anthropic`：Claude 原生 Messages API（`/v1/messages`，如 baseUrl `https://api.anthropic.com`）
  - `gemini`：Google 原生 `generateContent`（如 baseUrl `https://generativelanguage.googleapis.com/v1beta`）
- 安全：`baseUrl` 会做 SSRF 校验（仅 http/https，拒绝内网/环回/保留地址；本地模型自托管设 `LUMINA_ALLOW_PRIVATE_UPSTREAM=true`）
- 明文 `apiKey` 以 AES-256-GCM 加密入库，**任何接口不回传明文**

```json
{ "success": true, "code": "OK", "message": null,
  "data": { "id": 10, "provider": "deepseek", "model": "deepseek-chat",
            "status": "private", "format": "openai", "label": "主力",
            "createdAt": "…", "donatedAt": null } }
```

### 管理钥匙

```bash
curl http://localhost:8787/api/v1/keys -H "Authorization: Bearer $TOKEN"          # 列出
curl http://localhost:8787/api/v1/keys/providers                                  # 支持的提供商
curl -X POST http://localhost:8787/api/v1/keys/10/donate  -H "Authorization: Bearer $TOKEN"  # 捐入互助池
curl -X POST http://localhost:8787/api/v1/keys/10/withdraw -H "Authorization: Bearer $TOKEN" # 撤回
curl -X DELETE http://localhost:8787/api/v1/keys/10 -H "Authorization: Bearer $TOKEN"        # 删除（池中需先撤回）
```

> 捐赠要求该钥匙为**官方域名直连**（无自定义 baseUrl 或 baseUrl 即该 provider 官方地址）——防止受助者的对话被导向第三方中转服务器。

## 3. 互助池

```bash
curl http://localhost:8787/api/v1/pool -H "Authorization: Bearer $TOKEN"
```

```json
{ "success": true, "code": "OK", "message": null,
  "data": { "poolKeys": 3, "aidMode": true, "poolDailyLimit": 60,
            "usedToday": 2 } }
```

路由优先级（每次对话自动执行）：**自有 Key → 互助池 Key（需开互助模式，受每日配额）**。
同一提供商连续失败 5 次熔断 30 秒，期间自动跳到下一候选。

## 4. 对话

`message` ≤ 4000 字符；`history` 为可选多轮上下文（不含本条消息，最多 16 轮）。

### 4.1 阻塞式

```bash
curl -X POST http://localhost:8787/api/v1/chat \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "message": "今天加班到很晚，有点累",
    "history": [
      {"role": "user", "content": "你好，能陪我聊聊天吗？"},
      {"role": "assistant", "content": "当然可以，我一直在。你今天过得怎么样？"}
    ]
  }'
```

```json
{
  "success": true, "code": "OK", "message": null,
  "data": {
    "text": "辛苦了。你已经很努力了，接下来把今晚留给自己。",
    "mood": { "emotion": "tired", "intensity": 0.62 },
    "provider": "deepseek", "model": "deepseek-chat", "source": "own",
    "usage": { "promptTokens": 45, "completionTokens": 32 }
  }
}
```

`mood` 由模型输出（服务端剥离，正文不可见），失败时退回本地词典分析——客户端用它驱动光球的色温与律动。
`source`: `own` / `pool` / `mock`。

### 4.2 流式（SSE）

```bash
curl -N -X POST http://localhost:8787/api/v1/chat/stream \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"message": "有点焦虑，明天要汇报"}'
```

事件序列：

```
event: meta   data: {"provider":"deepseek","model":"deepseek-chat","source":"own","keyId":10}
event: delta  data: {"text":"先呼"}
event: delta  data: {"text":"——吸——。"}
…
event: mood   data: {"emotion":"anxious","intensity":0.7}
event: care   data: {"level":"urgent","minor":true}          ← 仅当模型检出危机信号
event: done   data: {"provider":"deepseek","model":"deepseek-chat","source":"own","messageId":42,"text":"全文…","care":{"level":"urgent"},"usage":{"promptTokens":45,"completionTokens":32}}
```

- `delta` 已服务端过滤：情绪/救助标签行（含未成形前缀）不会出现。
- `care`：模型输出 `[[care]]{"level":"urgent|gentle","minor":true}[[/care]]` 时触发。
  `urgent` = 自伤/轻生信号（客户端渲染醒目救助卡，一键直拨 12356 / 400-161-9995，
  `minor=true` 时追加 12355 青少年服务台）；`gentle` = 持续低落（温和版卡片）。
- `done.text` 为最终全文（含可能的词典兜底修正），以它为准落显示。
- 客户端断开即中止上游请求。

### 4.3 重新生成 / 编辑上一条

两个动作都走同一个对话接口，用 `mode` 声明意图——**上下文由服务端按 `chat_logs` 重建**，
客户端不需要（也不应该）自己拼历史：

| mode | 含义 | message |
|---|---|---|
| `append`（默认） | 普通新消息，用请求里的 `history` 作为上下文 | 必填 |
| `regenerate` | 丢弃最后一条助手回复，用库里同一条提问重新生成 | 可省略 |
| `edit` | 改写最后一条提问（旧回复一并作废）后重新生成 | 必填（新的提问文本） |

```bash
# 重新生成最后一条回复（不需要重发问题）
curl -N -X POST http://localhost:8787/api/v1/chat/stream \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"mode": "regenerate"}'

# 编辑上一条提问后重新回答
curl -X POST http://localhost:8787/api/v1/chat \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"mode": "edit", "message": "其实我今天还挺好的"}'
```

旧回复在新回复**成功生成后**才删除（同一事务内完成），所以生成失败不会把原来的答案弄丢；
若流式过程中途断开，旧回复同样保留，客户端重试即可。

### 4.4 用量（usage）

`usage` 直接取自上游回传，单位 token：

| 协议 | 来源字段 | 备注 |
|---|---|---|
| openai | `usage.prompt_tokens` / `completion_tokens` | 流式默认不在响应里带 usage，服务端会加 `stream_options.include_usage`；上游不认该字段时自动去掉重试 |
| anthropic | `usage.input_tokens` / `output_tokens` | 流式分 `message_start`（输入）与 `message_delta`（输出）两处；缓存命中/写入的 token 计入 `promptTokens` |
| gemini | `usageMetadata.promptTokenCount` / `candidatesTokenCount` | 只给 `totalTokenCount` 时用总数减 prompt 还原输出 |

上游没报用量（部分自建网关、Ollama 等）时字段为 `null`，**不会**用估算值冒充。

## 5. 心情轨迹与存档

```bash
curl "http://localhost:8787/api/v1/moods?limit=24" -H "Authorization: Bearer $TOKEN"
curl "http://localhost:8787/api/v1/moods/logs?limit=50" -H "Authorization: Bearer $TOKEN"
# → { "logs": [ { "role": "assistant", "content": "…", "care": null,
#                 "usage": { "promptTokens": 45, "completionTokens": 32 } } ] }
```

助手回复的 `usage` 与对话接口一致（历史记录里同样保留）；用户消息与更早的历史为 `null`。

### 清空对话存档（"新的开始"）

```bash
curl -X DELETE http://localhost:8787/api/v1/chat/history -H "Authorization: Bearer $TOKEN"
# → { "cleared": 42 }
```

清空该用户的全部 `chat_logs`（对话与心情轨迹随之清空）。身份、钥匙、互助状态不受影响。

`emotion` 取值：`calm` / `joy` / `love` / `sad` / `anxious` / `angry` / `lonely` / `hopeful` / `tired`。

## 6. 语音合成（TTS）

```bash
curl -X POST http://localhost:8787/api/v1/tts \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text": "晚安，好梦。", "voice": "alex", "model": "FunAudioLLM/CosyVoice2-0.5B"}'
```

- 返回 `audio/mpeg` 二进制流。
- **仅使用自有 Key**（互助池捐赠的 Key 不被语音消耗），沿 OpenAI 兼容 `/audio/speech` 逐候选降级。
- 支持语音的内置提供商：`openai`（gpt-4o-mini-tts）、`orcarouter`（openai/gpt-4o-mini-tts）、
  `siliconflow`（FunAudioLLM/CosyVoice2-0.5B）；请求 `model` 可覆盖；custom Key 必须显式传 `model`。
- 限流：每分钟 10 次。

## 7. 嵌入预设（网站组件）

把 Lumina 作为聊天组件嵌入第三方网站：站点主创建预设（模型配置 + Key 加密存服务端），
宿主页面一行 `<script src="/embed.js" data-config="预设ID">` 接入。访客零注册，
自动获得绑定预设的匿名会话，对话只走预设模型。

**管理接口**（需 `Authorization: Bearer <LUMINA_ADMIN_TOKEN>`，未配置该环境变量时禁用）：

```bash
# 创建预设
curl -X POST http://localhost:8787/api/v1/embeds \
  -H "Authorization: Bearer $LUMINA_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"provider":"deepseek","model":"deepseek-chat","apiKey":"sk-xxx",
       "label":"我的博客","greeting":"晚上好，我是这个网站的倾听伙伴。"}'
# provider 同 Key 管理（含 custom + format）；mock 提供商免 Key，适合演示

# 列出 / 删除
curl http://localhost:8787/api/v1/embeds -H "Authorization: Bearer $LUMINA_ADMIN_TOKEN"
curl -X DELETE http://localhost:8787/api/v1/embeds/emb_xxxx -H "Authorization: Bearer $LUMINA_ADMIN_TOKEN"
```

**匿名临时预设**（无鉴权；TTL 过期自动失效，惰性淘汰 + 每小时物理清理）：

```bash
curl -X POST http://localhost:8787/api/v1/embeds/temp \
  -H "Content-Type: application/json" \
  -d '{"provider":"deepseek","apiKey":"sk-xxx","label":"临时站点"}'
# → {"id":"emb_xxx","manageToken":"…","expiresAt":"…","ttlHours":24}
```

- TTL `LUMINA_EMBED_TEMP_TTL_HOURS`（默认 24，设 0 关闭匿名通道）；在场上限 `LUMINA_EMBED_TEMP_LIMIT`（默认 50）
- 过期后 config/session 一律 404；物理清理每小时一次
- `manageToken` 仅可删除自己创建的预设：`curl -X DELETE .../embeds/:id -H "x-embed-token: <manageToken>"`

**公开接口**（无鉴权；响应永不含密钥字段）：

```bash
# 预设公开配置（provider / providerLabel / model / greeting / label）
curl http://localhost:8787/api/v1/embeds/emb_xxxx/config

# 访客会话：deviceId 可由客户端生成（iframe 内 localStorage 按宿主站点天然分区）
curl -X POST http://localhost:8787/api/v1/embeds/emb_xxxx/session \
  -H "Content-Type: application/json" -d '{"deviceId":"……"}'
# → { token, user, greeting, deviceSecret } ；后续对话走 /api/v1/chat（source 为 embed 或 mock）
# 与主站注册相同：老访客 deviceId 必须带回匹配的 deviceSecret，否则 401 DEVICE_AUTH_FAILED。
# 预设过期/删除后，已绑定的访客会自动解绑并回退到正常路由（不再 503）。
```

> 匿名临时预设（`/embeds/temp`）只允许官方域名直连的 provider，不接受自定义中转 baseUrl。

## 8. 健康检查

```bash
curl http://localhost:8787/api/healthz
```

## 限流

| 维度 | 限额 |
|---|---|
| 单 IP 全局 | 240 次/分钟 |
| 单用户对话 | 20 次/分钟（突发 8） |
| 单用户语音合成 | 10 次/分钟 |
| 互助模式 | `LUMINA_POOL_DAILY_LIMIT`（默认 60 次/日） |
