# Adding Third-Party Services to ClawDao

ClawDao's **embedded-services subsystem** (plan
`docs/plans/v2/2.16-self-evolution/2026-06-22-006-embedded-services-architecture.md`)
lets you add a new agent runtime, API gateway, or remote service by
either dropping a manifest file or pasting a URL. No code, no Rust
rebuild, no dependency on the maintainer.

This guide walks through both modes and shows what the resulting
config looks like.

## Mode A — drop a manifest

This is the offline / reproducible path. Use it when:

- You want the service in a dotfiles repo
- The service runs locally (a Bun sidecar you can ship inside `vendors/`)
- You're debugging a configuration and want to iterate fast

### 1. Write the manifest

Create a file at `~/.clawdao/services/<name>.json`:

```jsonc
{
  "name": "my-agent",
  "version": "1.0.0",
  "description": "My local agent runtime",
  "runtime": "bun",
  "entry": "src/server.ts",
  "platforms": {
    "darwin":  { "bin": "../bin/bun" },
    "linux":   { "bin": "../bin/bun" },
    "win32":   { "bin": "../bin/bun.exe" }
  },
  "env": {
    "PORT": "5291",
    "HOSTNAME": "127.0.0.1",
    "MY_AGENT_TOKEN": "${MY_AGENT_TOKEN}"
  },
  "healthcheck": {
    "method": "GET",
    "path": "/api/health",
    "timeoutMs": 5000
  },
  "vendors": ["my-agent-sdk"],
  "ports": { "default": 5291 },
  "lifecycle": {
    "autoStart": true,
    "restartOnCrash": true,
    "gracefulShutdownMs": 3000
  },
  "permissions": ["chat", "agent"]
}
```

The full schema is at
`.claude/skills/clawdao-add-third-party-service/schema/service.schema.json`.
Validate locally:

```bash
node apps/desktop/scripts/validate-service-config.mjs ~/.clawdao/services/my-agent.json
```

The validator exits non-zero with the first schema violation.

### 2. Drop your source + vendors

The manifest path is resolved relative to `~/.clawdao/services/`, so
your directory should look like:

```
~/.clawdao/services/
├── my-agent.json
├── src/
│   └── server.ts        ← manifest.entry
└── bin/
    └── bun              ← manifest.platforms.<os>.bin (resolved relative to services/)
```

Vendors go under `vendors/` and are installed by
`scripts/ci/setup-embedded-services.cjs` at build time. For runtime-loaded
services the renderer expects them to be already installed (or
runtime-fetched) at start.

### 3. Restart clawdao (or click 刷新 in Settings → 第三方服务)

The service appears in the list with a "stopped" status. Click 启动 to
spawn it. The first start runs `bun install --production` if
`deps/node_modules` is missing.

## Mode B — paste a URL

This is the path for **remote** services — anything you don't want to
run in clawdao's process. The skill does the probe and writes the
manifest for you.

### Option 1: ask the skill

Tell the assistant:

> clawdao 加入 hermes，地址是 https://hermes.example.com

The `clawdao-add-third-party-service` skill kicks in, runs:

```bash
node .claude/skills/clawdao-add-third-party-service/scripts/probe-url.mjs \
  https://hermes.example.com \
  --write \
  --auth-token-env HERMES_TOKEN
```

It writes `~/.clawdao/services/hermes.json` and tells you to set
`HERMES_TOKEN` before clicking Start.

### Option 2: do it yourself in the UI

Open **设置 → 第三方服务 → 通过 URL 添加**, paste the URL, click
探测. The Rust side probes `/health` and `/openapi.json`, derives a
service name from the URL host, and shows a green check on success.
Click 保存 to write the manifest.

### Option 3: paste the JSON directly

Open **设置 → 第三方服务 → 通过 JSON 添加**, paste the manifest from
above, click 保存. The renderer does a client-side JSON parse before
calling `add_service` to fail fast on malformed input.

## Remote vs local — what's the difference?

The shim handles both transparently:

| `runtime` | What the Rust side does |
|-----------|------------------------|
| `bun`     | Spawns `<bin> <entry>` and waits for the healthcheck |
| `node`    | Same as bun but with the Node binary |
| `remote`  | Does not spawn anything. Renderer calls go through the Rust proxy in `services/service_proxy.rs`, which adds the bearer token (from `authTokenEnv`) and forwards. |

A remote service has no process to manage — Start just marks it
"running" and forwards from then on. Stop is the same. Auto-restart
on crash is **off** for remote (it doesn't apply).

## Bundling a service into the .app

If a third-party service becomes something every clawdao user wants,
promote it from `~/.clawdao/services/` to a bundled service:

1. Copy the manifest + `src/` + `vendors/` + `bin/` into
   `apps/desktop/src-tauri/resources/embedded/<name>/`.
2. Make sure `lifecycle.autoStart: true` in the bundled manifest.
3. Commit. The next build (`yarn build:mac:arm64`) picks it up via
   `scripts/ci/setup-embedded-services.cjs`.

The renderer doesn't care whether the service is bundled or
runtime-loaded — both come through the same `list_services` /
`start_service` commands.

## Removing a service

In the UI: click 移除 next to the service row. The manifest is
deleted from `~/.clawdao/services/`.

From the CLI:

```bash
rm ~/.clawdao/services/my-agent.json
```

The service stops responding to renderer calls on the next refresh
(no restart required).

## Bundled vs runtime — the actual difference

| | Bundled | Runtime-loaded |
|---|--------|----------------|
| Lives at | `apps/desktop/src-tauri/resources/embedded/<name>/` | `~/.clawdao/services/<name>.json` |
| Auto-installed (deps) at | Build time, by `setup-embedded-services.cjs` | Manual `bun install` |
| `autoStart` default | `true` | `false` |
| Bundle size impact | Adds to .app | None |
| Survives `~/.clawdao` wipe | n/a | **No** — user-owned |
| Update path | New .app version | Drop a new JSON |

Pick bundled when shipping to other users. Pick runtime-loaded for
personal configurations and debugging.
