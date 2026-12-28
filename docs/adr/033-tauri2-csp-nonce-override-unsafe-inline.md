# ADR-033：Tauri 2 自动注入 nonce 让 'unsafe-inline' 失效 — 修法与原理

> **状态**：已接受（2026-08-29 诊断 + 修法）
> **影响版本**：v1.0.28+（Tauri 2.11.0 起生效）

## 背景

2026-08-29 用户报告 ClawDao v1.0.28 dmg 安装后 RichEditor 工具栏按钮**竖排堆叠**（每个按钮一行），控制台报：

```
Refused to apply a stylesheet because its hash, its nonce, or
'unsafe-inline' does not appear in the style-src directive of the
Content Security Policy. (localhost, line 1, x29)
```

`x29` = AntD 5 cssinjs 注入的 29 个内联 `<style>` 标签全部被拒。**`tauri.conf.json` 里的 `style-src` 已含 `'unsafe-inline'`**——但实际生效的 csp 里 `'unsafe-inline'` **被 W3C 规范忽略**了。

dev 模式（Vite serve）正常，prod dmg 崩。`cd4c1fbf` (8/29 09:46) 修过一次 csp style-src 加 asset 协议，但**漏修了 nonce 覆盖 unsafe-inline 的副作用**。

## 根因（W3C 规范 + Tauri 2 行为）

**W3C CSP Level 2 规范关键条款**：

> If `'unsafe-inline'` is in the directive and one or more nonces or hashes are present, **`'unsafe-inline'` is ignored** for the purposes of allowing inline content.

**Tauri 2 11.0 行为**（`tauri-2.11.0/src/manager/mod.rs:96-104`）：

```rust
if dangerous_disable_asset_csp_modification.can_modify("style-src") {
  replace_csp_nonce(
    asset, STYLE_NONCE_TOKEN, &mut csp, "style-src", hash_strings.style,
  );
}
```

`replace_csp_nonce` 把 tauri-build 编译时算的 `splash <style>` 块 sha256 hash 烧进 binary，运行时追加 nonce 到 `style-src` 末尾。

**结果**：

```http
Content-Security-Policy: style-src 'self' 'unsafe-inline' asset: ... 'nonce-1178405508369768082'
```

**nonce 存在** → W3C 规范**忽略 `'unsafe-inline'`** → AntD 5 cssinjs 注入的 inline `<style>` 没有匹配 nonce → **全部被拒** → AntD Button 失去 flex 约束 → 工具栏竖排。

## 决策

`tauri.conf.json` 的 `app.security` 加 `dangerousDisableAssetCspModification: ["style-src", "script-src"]` —— 告诉 Tauri 2 **不要给 `style-src` 和 `script-src` 自动追加 nonce/hash**，让 `'unsafe-inline'` 真正生效。

```json
{
  "app": {
    "security": {
      "csp": {
        "default-src": "'self'",
        "style-src": "'self' 'unsafe-inline' asset: http://asset.localhost https://asset.localhost",
        "script-src": "'self'",
        "img-src": "'self' asset: http://asset.localhost https://asset.localhost data: blob:",
        "connect-src": "'self' asset: ipc: http://ipc.localhost ws://localhost:* http://localhost:* http://127.0.0.1:* https://ddn.net https://www.ddn.net https://m.ddn.net https://*.ddn.net",
        "font-src": "'self'",
        "media-src": "'self' blob: asset: http://asset.localhost https://asset.localhost",
        "frame-src": "'self' http://localhost:8000 https://ddn.net https://www.ddn.net",
        "object-src": "'none'"
      },
      "dangerousDisableAssetCspModification": ["style-src", "script-src"],
      "assetProtocol": { "enable": true, "scope": ["**/*", "$APPDATA/**", "$RESOURCE/**"] }
    }
  }
}
```

### 为什么选 list 不选 flag

`DisabledCspModificationKind` 是 untagged enum：

```rust
pub enum DisabledCspModificationKind {
  Flag(bool),    // 禁所有 directive
  List(Vec<String>),  // 只禁指定 directive
}
```

- **`Flag(true)`** 太激进：会禁掉 Tauri 对 `default-src` / `img-src` / `connect-src` 等的自动补全（asset 协议 / IPC 协议）
- **`List(["style-src", "script-src"])`** 精准只禁我们撞坑的两个 directive，其它保留 Tauri 2 的自动补全

### script-src 为什么也禁

`script-src 'self'` + Tauri 自动加 sha256 hash（给 splash 用）：`'self'` 已经覆盖 splash 的外联 `<script type="module" crossorigin src="...">`。**禁掉 Tauri 注入 hash 不影响 splash 加载**（外联脚本走 'self' 通过），但**避免类似 nonce-覆盖-unsafe-inline 的潜在 trap**（虽然 script-src 没用 'unsafe-inline'，但保持 list 对称、避免未来误用 'unsafe-inline' 引入新 trap）。

## 备选方案

### A. 用 AntD 5 `static-style-extract`（SSR 风格 build-time 抽 css）

**否决**——需要改 build pipeline + 全量预渲染所有用到的组件，对增量开发不友好。ClawDao 大量使用 AntD 5 theme dynamic，一行 csp 配置比改架构值得多。

### B. 升级 AntD 6 + `zeroRuntime: true`

**否决**——AntD 6 默认仍是 cssinjs 运行时注入（架构没变），不主动配 `zeroRuntime` 仍撞同样 bug。配 `zeroRuntime` 又失去 theme dynamic 切换灵活性。**为修一行 csp 升级大版本不值**。

### C. 完全删 `style-src` directive（让 csp fall back 到 `default-src`）

**否决**——`default-src 'self'` 不允许 inline style，更严格，反而更糟。

### D. 不禁 Tauri 注入，改 splash style 为外联 css

**否决**——splash 是 index.html 内嵌的，改外联要改 vite 配置 + 验证优先级，工程量比一行 csp 配置大得多，且**不解决 AntD cssinjs 注入的根因**。

## 影响

- 修改文件：`apps/desktop/src-tauri/tauri.conf.json`（1 行新增）
- Tauri 版本：≥ 2.11.0（字段 `dangerousDisableAssetCspModification` 在 2.11+ 加）
- 不影响 `script-src`：splash 的外联 `<script type="module" crossorigin src="...">` 走 `'self'` 通过
- 不影响 splash 内联 `<style>` 块：内联 `<style>` 走 `'unsafe-inline'` 通过（**这正是 Tauri 2 注入 nonce 想保护的资源**——禁了之后靠 'unsafe-inline' 兜底）
- 测试：手工 F12 console 验证（无自动化测试；CSP 是 webview 运行时行为，jsdom 不支持真 CSP 注入）

## 验证步骤

1. `yarn build` 重打 dmg（`cargo build --release` 把新 csp 配置烧进 binary）
2. 装新 dmg
3. F12 console 跑：

   ```js
   fetch(window.location.href).then(r => console.log(r.headers.get('content-security-policy')))
   ```

4. **修复前**：`style-src 'self' 'unsafe-inline' asset: ... 'nonce-1178405508369768082'`（有 nonce）
5. **修复后**：`style-src 'self' 'unsafe-inline' asset: ...`（无 nonce，'unsafe-inline' 真正生效）
6. 打开任意 `.md` 文件，工具栏横向排列
7. AntD 5 所有组件（Button / Radio / Select 等）正常渲染

## 教训

- **CSP 修改后必须 F12 dump 实际 csp 验证**——文件里写的跟 webview 实际生效的不一定一致（Tauri 2 有 transform）
- **W3C 规范细节会咬人**——'unsafe-inline' + nonce/hash 共存时 'unsafe-inline' 被忽略，是 spec 而非 bug
- **"反复修改 csp 还修不好" 是 strong signal**——通常根因在 csp 注入链路的非显然层（Tauri 2 11.0 的 nonce 自动注入就是这种）
- **AGENTS.md 必填**（已在更新）：v1.0.28+ 项目默认带 `dangerousDisableAssetCspModification: ["style-src", "script-src"]`，避免未来 csp 重构再撞这个坑

## 后续

- 监控 Tauri 2 后续版本（2.12+）是否提供更优雅的 csp disable 方式
- AntD 6 + `zeroRuntime` 作为 v1.1+ 性能优化选项评估（与本 bug 无关）
