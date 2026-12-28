# Model Providers

ClawDao's Pi Agent ships with **26 built-in providers** (see
`@earendil-works/pi-ai/dist/models.generated.js`). For providers Pi
doesn't ship — almost entirely the 国内 ecosystem — ClawDao uses an
**OpenAI-compat shim** in `~/.clawdao/providers.json`. The shim is
config-only: no Rust change, no JS code, no new dependency. You set
`api: "openai-completions"`, `baseUrl`, and `_apiKey` and the renderer
shows the new provider alongside the built-ins.

This guide is the user-facing reference for that shim.

## Quick start

```bash
# 1. Copy the template
cp apps/desktop/bundled/config-templates/providers.json.example ~/.clawdao/providers.json

# 2. Edit ~/.clawdao/providers.json — fill in the _apiKey fields you have
#    (env-var references like ${OPENAI_API_KEY} are read from your shell).

# 3. Restart clawdao. The Settings → 模型管理 page now lists every
#    provider whose _apiKey resolved to a non-empty value.
```

That's it. The sidecar merges `providers.json` with Pi's 26 built-ins
at startup; you don't need to disable anything (the built-ins stay
enabled unless you add them to `_disabledBuiltIns`).

## The 26 Pi built-ins

Verified against `node -e "console.log(require('@earendil-works/pi-ai/dist/models.generated.js').filter(m => m.api).map(m => m.provider).filter((v,i,a) => a.indexOf(v) === i).join('\\n'))"`
on 2026-06-22.

```
amazon-bedrock, anthropic, azure-openai-responses, cerebras,
cloudflare-ai-gateway, cloudflare-workers-ai, deepseek, fireworks,
github-copilot, google, google-vertex, groq, huggingface, kimi-coding,
minimax, mistral, moonshotai, moonshotai-cn, openai, openai-codex,
opencode, opencode-go, openrouter, together, vercel-ai-gateway, zai
```

If you want to disable any of them (e.g. you don't have an OpenAI key
and the renderer is showing too much noise), add it to
`_disabledBuiltIns`:

```json
{
  "_disabledBuiltIns": ["openai-codex", "opencode-go"],
  "providers": [...]
}
```

## 国内 providers — the OpenAI-compat shim

The 9 providers below are **not** in Pi's 26 built-ins. They all
expose an OpenAI-compatible API surface, so the shim just wires the
right `baseUrl`:

| Provider    | ClawDao id  | baseUrl                                                | API-key env var       |
|-------------|-------------|--------------------------------------------------------|-----------------------|
| 阿里云百炼   | `bailian`   | `https://dashscope.aliyuncs.com/compatible-mode/v1`    | `DASHSCOPE_API_KEY`   |
| 百度千帆    | `qianfan`   | `https://qianfan.baidubce.com/v2`                      | `QIANFAN_API_KEY`     |
| 腾讯混元    | `hunyuan`   | `https://api.hunyuan.tencent.com/v1`                   | `HUNYUAN_API_KEY`     |
| 字节豆包    | `doubao`    | `https://ark.cn-beijing.volces.com/api/v3`             | `ARK_API_KEY`         |
| 讯飞星火    | `spark`     | `https://spark-api-open.xf-yun.com/v1`                 | `SPARK_API_KEY`       |
| 商汤日日新  | `sensetime` | `https://api.sensenova.cn/compatible-mode/v1`          | `SENSENOVA_API_KEY`   |
| 阶跃星辰    | `stepfun`   | `https://api.stepfun.com/v1`                           | `STEPFUN_API_KEY`     |
| 零一万物    | `yi`        | `https://api.lingyiwanwu.com/v1`                       | `YI_API_KEY`          |
| MiniMax (abab) | `minimax-abab` | `https://api.minimax.io/v1`                       | `ABAB_API_KEY`        |

### Adding a provider Pi already supports but you want a custom baseUrl

Same shape, just point `baseUrl` at your gateway:

```json
{
  "id": "anthropic",
  "api": "anthropic-messages",
  "baseUrl": "https://my-anthropic-proxy.example.com",
  "_apiKey": "${ANTHROPIC_API_KEY}",
  "models": ["claude-sonnet-4-5"]
}
```

The renderer treats this as a separate provider id, so the built-in
`anthropic` entry stays visible alongside your custom one.

### Adding a brand-new provider Pi doesn't know about

If the upstream isn't OpenAI-compatible at all (e.g. Google's Gemini
function-calling shape), you can't use the shim — you'd need to
extend `@earendil-works/pi-ai` itself. For 99% of 国内 APIs the
shim is enough. If you hit a provider that needs the full shim, file
an issue; we add it to Pi's `registerBuiltInApiProviders()` only when
multiple clawdao users need it.

## Troubleshooting

### "Provider shows up in the list but `auth.json` is missing"

`providers.json` is just metadata. Real API keys live in
`~/.clawdao/auth.json` and are populated by the renderer when you
click **模型管理 → Add Key**. The sidecar merges both files at
runtime — `providers.json` says which ids exist; `auth.json` says
which ones have keys.

### "Env var not resolving"

`${VAR_NAME}` placeholders are expanded at sidecar startup. They
read from the **sidecar's** environment, which inherits the Tauri
process's environment. If you set the var in your shell after
starting the app, restart clawdao.

### "Model id not found"

Some providers (notably Bailian and OpenRouter) gate model names
behind their own routing. If a model in your `models[]` list returns
404, the model has been deprecated — remove it and try a newer one.

## Related files

- `apps/desktop/bundled/config-templates/providers.json.example` —
  the template you copy to `~/.clawdao/providers.json`.
- `packages/clawdao/src/server/pi-runtime.ts`
  — runtime that merges `providers.json` with Pi's built-ins.
- `packages/web/src/components/SettingsPanel/ModelTab.tsx` —
  renderer UI that lists every provider.
