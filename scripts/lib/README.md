# `scripts/lib/` — VM bootstrap & dev-init utilities

> One-stop menu for first-time machine setup and one-shot install+build flows.
> Full rationale and per-OS details: [docs/guides/multi-platform-vm-dev.md](../../docs/guides/multi-platform-vm-dev.md).
> Decision record: [docs/adr/021-multi-platform-vm-dev.md](../../docs/adr/021-multi-platform-vm-dev.md).

## Quick reference

| File | Purpose | Run on |
|------|---------|--------|
| `vm-bootstrap.sh` | Linux VM toolchain install (apt + rustup + nvm + corepack) | Linux / WSL2 |
| `vm-bootstrap.ps1` | Windows VM toolchain install (VS Build Tools + Rust + Node + LLVM + NSIS + WebView2 + Dev Mode) | Windows VM or real Windows host |
| `dev-init.ps1` | **All-in-one for Windows:** runs `vm-bootstrap.ps1` + `yarn build` end-to-end | Windows VM or real Windows host |
| `dev-init.bat` | Self-elevating launcher for `dev-init.ps1` (UAC dialog auto-triggers; you just click Yes) | Windows VM or real Windows host |

## When to use which

### "I just cloned the repo on a fresh Windows VM, get me to a working `yarn build`"

```cmd
:: From Explorer or Win+R:
%REPO_ROOT%\scripts\lib\dev-init.bat
```

Or, in a regular PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\lib\dev-init.ps1
```

This will:
1. Refuse to run unless you accept the UAC elevation dialog
2. Run `vm-bootstrap.ps1` to install MSVC + Rust + LLVM + Node + WebView2 + NSIS + Dev Mode
3. Configure cargo/USTC + rustup/Tuna mirrors (China-friendly)
4. Run `yarn build` end-to-end
5. Log everything to `<repo-root>/install-and-build.log`

**Duration:** ~20-40 minutes (most of it is the MSVC download).

### "I want to do the toolchain install manually, build later"

Just `vm-bootstrap.ps1` directly:

```powershell
# (admin) install MSVC + Rust + LLVM + Node + NSIS
powershell -ExecutionPolicy Bypass -File .\scripts\lib\vm-bootstrap.ps1

# (regular shell) build whenever you want
yarn build
```

### "I'm on Linux, give me a fresh dev box"

```bash
bash scripts/lib/vm-bootstrap.sh
# then:
yarn install
yarn build:linux
```

### "I'm on macOS, what do I do?"

Nothing — the macOS host has all native tools (Xcode CLT, Rust, Node). Just `yarn install` and `yarn dev:desktop` or `yarn build:mac:arm64`.

## Windows init + build: full flow

This is the **canonical Windows first-time setup** — copy-paste and walk away.

1. **Clone to a real NTFS path** (e.g. `C:\dev\clawdao`). Avoid psf / OneDrive / shared folders — see [preflight docs](../../docs/guides/multi-platform-vm-dev.md#3-项目在-vm-内的正确路径).

2. **Run the dev-init launcher**:
   ```cmd
   C:\dev\clawdao\scripts\lib\dev-init.bat
   ```
   UAC prompt appears → click **Yes** → black console window opens, runs through 5 steps.

3. **Monitor progress from another shell**:
   ```powershell
   Get-Content C:\dev\clawdao\install-and-build.log -Wait
   ```

4. **Done?** Look for the final exit code in the log:
   - `vm-bootstrap.ps1 exit: 0` — toolchain installed OK
   - `yarn build exit: 0` — full Tauri build succeeded
   - Anything else — check the log for the failing step

5. **Run the built app**:
   ```
   C:\dev\clawdao\target\<arch>\release\clawdao.exe
   ```

## Network note (China / restricted networks)

Both `vm-bootstrap.ps1` and `dev-init.ps1` preconfigure mirrors for rustup (Tuna) and cargo (USTC). If you're on a network where:
- `static.rust-lang.org` is reachable directly — fine, no change needed
- GitHub is slow or blocked — pre-cache the Tauri installers manually:
  ```powershell
  # NSIS 3.11
  Invoke-WebRequest "https://gh-proxy.com/https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.11/nsis-3.11.zip" `
    -OutFile "$env:LOCALAPPDATA\tauri\NSIS\nsis-3.11.zip" -UseBasicParsing
  Expand-Archive "$env:LOCALAPPDATA\tauri\NSIS\nsis-3.11.zip" "$env:LOCALAPPDATA\tauri\NSIS" -Force

  # nsis_tauri_utils.dll
  Invoke-WebRequest "https://gh-proxy.com/https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll" `
    -OutFile "$env:LOCALAPPDATA\tauri\NSIS\nsis_tauri_utils.dll" -UseBasicParsing
  ```

If GitHub is fine, you don't need to do anything — Tauri will download them itself on the first `yarn build`.

## Output layout (what gets created)

| File | What it is |
|------|-----------|
| `install-and-build.log` | Full transcript of the dev-init run (toolchain install + build output). Lives at `<repo-root>/install-and-build.log`. |
| `target/<arch>/release/clawdao.exe` | The actual desktop app binary (62 MB on x64). Lives at `<repo-root>/target/<arch>/release/clawdao.exe`. |

The `target/` directory is at the **monorepo root** because `apps/desktop/src-tauri/.cargo/config.toml` sets `target-dir = "../../../target"`. This means:

- If you `cd` into `apps/desktop/` and run cargo, output goes to `target/` at the **monorepo root** — not inside `apps/desktop/`. This is intentional (cleaner CI artifact collection) but can be surprising.

## Common pitfalls

| Symptom | Cause | Fix |
|---------|-------|-----|
| UAC prompt doesn't appear | Already running as admin OR `net session` blocked | The .bat will detect admin and skip re-launching |
| `EISDIR: illegal operation on a directory` on `yarn install` | Project is on psf / OneDrive / shared folder | Clone to real NTFS (e.g. `C:\dev\clawdao`) |
| `error: linker 'cc' not found` (Linux) | Missing `build-essential` | `apt install build-essential` |
| `Bun fails to launch` on Windows ARM64 | x64 Bun doesn't work under WoA emulation | Pre-build `bin/launcher.js` on Mac via `bun build src/launcher.ts --outfile bin/launcher.js --target bun` and commit |
| MSI / NSIS bundler fails with TLS error | GitHub network blocked | Pre-cache the installers (see above) or use `yarn build:win:x64 --no-bundle` |

## See also

- [docs/guides/multi-platform-vm-dev.md](../../docs/guides/multi-platform-vm-dev.md) — full VM setup guide for all three platforms
- [docs/adr/021-multi-platform-vm-dev.md](../../docs/adr/021-multi-platform-vm-dev.md) — decision record (why VM instead of CI)
- [AGENTS.md §v1.0.24+ Multi-platform build environment](../../AGENTS.md) — top-level rules
