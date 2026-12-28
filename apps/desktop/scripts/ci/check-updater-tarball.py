#!/usr/bin/env python3
"""校验 macOS updater tarball（`<App>.app.tar.gz`）能否被 Tauri updater 解包。

为什么需要它
------------
`tauri-plugin-updater` 2.10.1 的 macOS 解包逻辑（`src/updater.rs`）是::

    let collected_path: PathBuf = entry.path()?.iter().skip(1).collect();
    let extraction_path = tmp_extract_dir.path().join(&collected_path);
    entry.unpack(&extraction_path)      // tar crate：把内容写到 dst **本身**

`skip(1)` 的本意是**剥掉顶层 `<App>.app/`**（最后把解包目录整体 rename 成
`/Applications/<App>.app`）。

⚠️ **但只要 tar 里出现「path 只有一个分量」的文件条目**，`skip(1)` 就会把唯一
分量也吃掉 ⇒ `extraction_path` 落到**临时目录本身**（是目录，不是文件）
⇒ tar crate 无法把文件写进目录 ⇒ 用户看到::

    download/install failed: failed to unpack `._ClawDao.app`
      into `/var/folders/…/T/tauri_updated_appXXXX`

而 macOS 自带的 **bsdtar 默认就会塞 AppleDouble 元数据条目 `._*`**（xattr /
资源叉）⇒ 我们打出来的 tar **第一条**就是 `._ClawDao.app`
⇒ **macOS 用户自动更新 100% 必炸**（与网络 / 签名 / 磁盘无关）。

⭐⭐⭐ **为什么要用 python 而不是 `tar -tzf`**：
`bsdtar`（macOS 自带的 tar）把 `._*` 当作 **xattr** 处理 ⇒ **`tar -tzf` 根本
看不见它们** ⇒ 用它做检查等于**没检查**（本仓实测踩过：守卫恒绿、
变异直接漏过）。python 的 `tarfile` 按标准读 pax/ustar 头 ⇒ 能看见。

判定（与插件的解包语义**逐条对齐**）
----------------------------------
1. tar 里**不得有任何** AppleDouble 条目（任意层级的 `._*`）。
2. **每个文件条目的 path 分量数必须 ≥ 2**（否则插件的 `skip(1)` 会把它解到
   临时目录上 ⇒ 必炸）—— 这是「插件能解开」的**充要条件**。
3. 第一条必须是**顶层目录** `<App>.app/`（插件靠它剥一层）。

用法
----
    python3 check-updater-tarball.py <path/to/App.app.tar.gz>

退出码：0 = 通过；1 = 不通过（stderr 打印原因）。
"""

import sys
import tarfile


def main(argv):
    if len(argv) != 2:
        print(f"usage: {argv[0]} <app.tar.gz>", file=sys.stderr)
        return 2
    path = argv[1]

    try:
        archive = tarfile.open(path)
    except Exception as exc:  # noqa: BLE001
        print(f"[check-updater-tarball] 无法打开 tar：{exc}", file=sys.stderr)
        return 1

    with archive:
        members = archive.getmembers()

    problems = []

    # ── 判据 1：不得有 AppleDouble 条目 ──────────────────────────────
    apple_double = [
        m.name for m in members if any(s.startswith("._") for s in m.name.split("/"))
    ]
    if apple_double:
        problems.append(
            f"含 {len(apple_double)} 个 macOS AppleDouble 条目（例：{apple_double[0]}）"
            f" ⇒ 打包必须用 COPYFILE_DISABLE=1（或 tar --no-mac-metadata）"
        )

    # ── 判据 2：每个文件条目的 path 分量数必须 ≥ 2 ───────────────────
    #    （这是「插件能解开」的充要条件：插件会 skip(1) 剥掉第一层）
    single_component_files = []
    for m in members:
        if not m.isfile():
            continue
        segments = [s for s in m.name.split("/") if s not in ("", ".")]
        if len(segments) < 2:
            single_component_files.append(m.name)
    if single_component_files:
        problems.append(
            f"有 {len(single_component_files)} 个文件条目的 path 只有 1 个分量"
            f"（例：{single_component_files[0]}）"
            f" ⇒ 插件的 skip(1) 会把它解到临时目录上 ⇒ 「failed to unpack」"
        )

    # ── 判据 3：第一条必须是顶层 `<App>.app/` 目录 ────────────────────
    if members:
        first = members[0]
        first_name = first.name.rstrip("/")
        if not (first_name.endswith(".app") and first.isdir()):
            problems.append(
                f"第一条条目必须是顶层 '<App>.app/' 目录，实际是 '{first.name}'"
                f"（type={first.type!r}）"
            )
    else:
        problems.append("tar 是空的")

    if problems:
        print(f"[check-updater-tarball] ❌ {path}", file=sys.stderr)
        for p in problems:
            print(f"    - {p}", file=sys.stderr)
        return 1

    print(
        f"[check-updater-tarball] ✅ {path}："
        f"{len(members)} 个条目，无 AppleDouble，全部文件条目 path 分量数 ≥ 2"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
