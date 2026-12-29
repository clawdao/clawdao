# ⚠ ClawDao 本地补丁(先读这段,勿回退)

本目录是 **vendored 副本**,相对上游 `msedge-tts 0.4.1` 有且只有两处本地改动:

1. `Cargo.toml` —— `[dependencies.rustls]` 关 `default-features`,改
   `features = ["ring","std","logging","tls12"]`。
2. `src/voice/blocking.rs` —— crypto provider 由 `aws_lc_rs` 换成 `ring`(两处)。

**原因**:上游用 rustls 默认 features ⇒ `aws_lc_rs` ⇒ `aws-lc-sys` 进入依赖图,
而 `aws-lc-sys` 在 Windows ARM64 上编不动(本机唯一的 clang 是 llvm-mingw,
不认 MSVC 风格参数)。详见
`docs/guides/releases/2-build-and-release.md` §12.12 / §12.12.1。

**改动这两处以外的内容前,先与上游 diff**:
`~/.cargo/registry/src/*/msedge-tts-0.4.1`。

---

<!-- ↓↓↓ 以下为上游原文,仅供参考 ↓↓↓ -->

# msedge-tts — agent instructions

## Build & verify

```bash
cargo fmt --check
cargo clippy --all-features
cargo check --all-features
cargo build --all-features
cargo test                   # no #[test] functions — examples-only verification
```

CI runs these on push/PR to `master` via `.github/workflows/rust.yml`. Platform coverage: `fmt` + `clippy` on ubuntu; `check` + `build` + `test` on ubuntu/windows/macos. Android cross-compile via `cross` in `.github/workflows/android.yml` (manual `workflow_dispatch` only).

## Feature flags

| Feature | Purpose |
|---|---|
| `blocking` (default) | Sync client/stream + voice list |
| `smol-runtime` | Async with smol |
| `tokio-runtime` | Async with tokio |
| `proxy` | SOCKS4/5 + HTTP CONNECT (pairs with any runtime) |

`proxy` is not standalone — pair it with a runtime feature.

## Run examples

```bash
cargo run --example synthesize                          # blocking (default)
cargo run --example synthesize_proxy --features proxy    # blocking + proxy
cargo run --example synthesize_smol_async --features smol-runtime
cargo run --example synthesize_tokio_async --features tokio-runtime
```

Blocking examples live in `examples/` root. Async examples are under `examples/smol/` and `examples/tokio/`. Examples requiring `proxy` declare it via `[[example]] required-features` in `Cargo.toml`.

## Notable quirks

- **edition 2024** — requires a very recent Rust toolchain.
- **No `#[test]` functions** anywhere; examples are the only verification path.
- **`rust-analyzer`** is configured for `--all-features` (`.vscode/settings.json`).
- **`Sec-MS-GEC` header** generated via SHA-256 of truncated ticks as a China 403 workaround (see `gen_sec_ms_gec()` in `src/tts/mod.rs:166`).
- **Proxy implementation** is hand-rolled (SOCKS4/5 + HTTP CONNECT) in `src/tts/proxy/`.
- **Linux build** needs `libasound2-dev` for `rodio` dev-dependency (installed automatically in CI).

## Project structure

- Library in `src/`: `tts/` (client, stream, proxy), `voice/`, `error.rs`, `constants.rs`, `lib.rs`
- Blocking examples in `examples/`, async examples split into `examples/smol/` and `examples/tokio/`
