#!/usr/bin/env node
/**
 * `tauri.conf.json` 真实 schema 校验守卫。
 *
 * ── 为什么需要这个文件 ────────────────────────────────────────────────
 * 2026-10-13 我给 `bundle.windows.signCommand` 写了
 * `{ command, args }`，但 Tauri 2.11 的定义是
 * `{ cmd, args }`（见 node_modules/@tauri-apps/cli/config.schema.json
 * → definitions.CustomSignCommandConfig → required: ["args","cmd"]）。
 *
 * 后果不是"某处报错"，而是**整个 tauri.conf.json 校验失败**，
 * 任何 tauri CLI 子命令都直接退出：
 *
 *     Error `"tauri.conf.json"` error on `bundle > windows > signCommand`:
 *     {...} is not valid under any of the schemas listed in the 'anyOf' keyword
 *
 * 而同批交付的 `nsis-installer-regressions.test.mjs` 对签名的断言是
 * **文本匹配**（"断言 signCommand 存在 + 三种证书模式变量"），
 * 它照样全绿 —— 因为它从没让 Tauri 的校验器看过这个对象。
 *
 * 这就是本文件的全部意义：**文本断言能守住"我们写了什么"，
 * 守不住"我们写的东西 Tauri 认不认"。** 后者只有真校验器说了算。
 *
 * ── 为什么 spawn 真 CLI 而不是引 ajv ──────────────────────────────────
 * 1. 仓库没有 ajv，引入它要动 package.json + lockfile，为一个测试不值得；
 * 2. 真 CLI 用的是**我们正在用的那份** schema（node_modules 里那份），
 *    不存在测试侧和运行时版本漂移；
 * 3. 将来 Tauri 升级改了字段名，这个测试会**在升级当场变红**，
 *    而不是等到下一次 Windows 打包（半小时起）才暴露。
 *
 *   node --test apps/desktop/scripts/__tests__/tauri-config-schema.test.mjs
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, "..", "..");
const monorepoRoot = path.resolve(desktopRoot, "..", "..");
const SRC_TAURI = path.join(desktopRoot, "src-tauri");
const confPath = path.join(SRC_TAURI, "tauri.conf.json");
const schemaPath = path.join(
  monorepoRoot,
  "node_modules",
  "@tauri-apps",
  "cli",
  "config.schema.json",
);

/**
 * 跑一个**只解析配置、不触发构建**的 tauri CLI 子命令。
 *
 * 选 `inspect wix-upgrade-code` 是因为它在 v2.11 里：
 *   - 会完整解析并校验 tauri.conf.json（配置非法直接非零退出）；
 *   - 不需要 cargo / 编译产物 / 网络，几百毫秒内返回；
 *   - 我们已在 tauri.conf.json 里显式锁了 wix.upgradeCode，
 *     它的输出还能顺便断言"锁定值确实被认到"。
 *
 * 返回 { status, stdout, stderr }，不抛 —— 让每个测试自己断言。
 */
function runTauriConfigCheck() {
  const cli = path.join(
    monorepoRoot,
    "node_modules",
    "@tauri-apps",
    "cli",
    "tauri.js",
  );
  const res = spawnSync(
    process.execPath,
    [cli, "inspect", "wix-upgrade-code"],
    {
      cwd: desktopRoot,
      encoding: "utf8",
      timeout: 60_000,
      // Tauri CLI 会往 stderr 写进度日志；不设 shell，避免 PowerShell
      // 把 Node 参数重新解析一遍（历史上踩过 cd 不改 CWD 的同类坑）。
      windowsHide: true,
    },
  );
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

/** CLI 是否可用（没装依赖时优雅跳过，而不是误报配置有问题）。 */
const cliAvailable = fs.existsSync(
  path.join(monorepoRoot, "node_modules", "@tauri-apps", "cli", "tauri.js"),
);

const schema = fs.existsSync(schemaPath)
  ? JSON.parse(fs.readFileSync(schemaPath, "utf8"))
  : null;
const conf = JSON.parse(fs.readFileSync(confPath, "utf8"));

describe("tauri.conf.json 通过 Tauri 真 schema 校验", () => {
  let result;

  before(() => {
    if (!cliAvailable) return;
    result = runTauriConfigCheck();
  });

  it("@tauri-apps/cli 已安装（否则后续校验全部跳过）", () => {
    assert.ok(
      cliAvailable,
      "node_modules/@tauri-apps/cli/tauri.js 不存在 —— 先 `yarn install`。" +
        "本组测试会在没有校验器的情况下静默跳过，那等于没有守卫。",
    );
  });

  it("config.schema.json 存在（我们对着它断言字段名）", () => {
    assert.ok(
      schema,
      `找不到 ${schemaPath} —— 无法核对 Tauri 字段名，` +
        "自定义断言会失去依据（宁可直接失败，不要无声跳过）。",
    );
  });

  it("CLI 解析配置成功（exit 0）", (t) => {
    if (!cliAvailable || !result) return t.skip("CLI 不可用");
    assert.equal(
      result.status,
      0,
      `tauri CLI 拒绝 tauri.conf.json —— ` +
        `整个配置非法，任何 tauri 命令都会直接失败。\n` +
        `--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  });

  it("没有任何字段不满足 schema 的报错", (t) => {
    if (!cliAvailable || !result) return t.skip("CLI 不可用");
    const combined = `${result.stdout}\n${result.stderr}`;
    // 这串文案来自 Tauri 对 jsonschema crate 的错误格式化，
    // 是"配置里某个字段名/类型不对"的唯一可靠信号。
    assert.ok(
      !combined.includes("is not valid under any of the schemas"),
      "配置里有字段不合法：\n" + combined,
    );
  });

  it("没有 JSON 解析错误（配置文件本身是合法 JSON）", () => {
    // 能走到这里说明 readFileSync + JSON.parse 已成功；显式断言防止
    // 将来有人把解析塞进 try/catch 之后这个测试变成空壳。
    assert.equal(typeof conf, "object");
    assert.notEqual(conf, null);
  });
});

describe("signCommand 用 Tauri 认可的字段名（2026-10-13 的 P0 回归守卫）", () => {
  const signCommand = conf.bundle?.windows?.signCommand;

  it("signCommand 存在", () => {
    assert.ok(signCommand, "bundle.windows.signCommand 被删了？");
  });

  it("字段名是 `cmd` 而不是 `command`", () => {
    // Tauri 2.11 → definitions.CustomSignCommandConfig:
    //   required: ["args", "cmd"]
    //   additionalProperties: false
    // 写成 `command` 会因为 additionalProperties:false + required 缺失而失败。
    assert.ok(
      Object.hasOwn(signCommand, "cmd"),
      "signCommand 必须用 `cmd`。写成 `command` 会让**整个 tauri.conf.json** " +
        "校验失败，表现为 `tauri inspect` / `tauri build` 直接报错退出，" +
        "而不是某个签名功能单独失效 —— 迷惑性极强。",
    );
    assert.ok(
      !Object.hasOwn(signCommand, "command"),
      "signCommand 里同时存在 `command` 是错的：`command` 不是合法字段名" +
        "（additionalProperties: false），必须删掉。",
    );
  });

  it("args 是非空字符串数组，且含 %1 占位符", () => {
    // Tauri 会把 %1 替换成待签名文件路径；没有 %1 就等于没配 signCommand。
    assert.ok(Array.isArray(signCommand.args), "args 必须是数组");
    assert.ok(signCommand.args.length > 0, "args 不能为空");
    for (const [i, a] of signCommand.args.entries()) {
      assert.equal(typeof a, "string", `args[${i}] 必须是字符串`);
    }
    assert.ok(
      signCommand.args.includes("%1"),
      "args 必须含 %1（Tauri 用它填待签名文件路径）。",
    );
  });

  it("schema 里 CustomSignCommandConfig 的必填项确实是 args + cmd", () => {
    // 防止我们把"当前 Tauri 版本恰好叫 cmd"当成永恒事实。
    // 将来 Tauri 改字段名，这一条先红，提醒我们同步改配置与本文件。
    assert.ok(schema, "需要 config.schema.json");
    const def = schema.definitions.CustomSignCommandConfig;
    const objectForm = def.anyOf.find((x) => x.type === "object");
    assert.ok(objectForm, "CustomSignCommandConfig 应有一个 object 形态");
    assert.deepEqual(
      [...objectForm.required].sort(),
      ["args", "cmd"],
      "Tauri 的 CustomSignCommandConfig 必填项变了 —— " +
        "请同步 tauri.conf.json 的 signCommand 与本守卫测试。",
    );
  });
});

describe("MSI 相关配置（迁移预置，当前 MSI 仍处禁用状态）", () => {
  const wix = conf.bundle?.windows?.wix;

  it("upgradeCode 已显式锁定", () => {
    // Tauri 默认按 "<productName>.exe.app.x64" 生成 UUIDv5。
    // 一旦改 productName，upgradeCode 会静默变化 →
    // Windows 把新版当成另一个应用 → 用户机器上出现两个 ClawDao。
    // 所以它必须是写死的常量，不能靠默认值。
    assert.ok(wix, "bundle.windows.wix 未配置");
    assert.equal(
      typeof wix.upgradeCode,
      "string",
      "upgradeCode 必须显式写死，不能依赖 Tauri 从 productName 推导",
    );
    assert.match(
      wix.upgradeCode,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      `upgradeCode 不是合法 GUID: ${wix.upgradeCode}`,
    );
  });

  it("语言包含简体中文", () => {
    assert.ok(Array.isArray(wix.language), "wix.language 应为数组");
    assert.ok(
      wix.language.some((l) => /^zh(-|_)/i.test(l)),
      `wix.language 应含 zh-CN / zh-TW，实际是 ${JSON.stringify(wix.language)}`,
    );
  });

  it("publisher 已显式设置（MSI Manufacturer + 签名主体标识）", () => {
    // 不设置时 Tauri 取 identifier 的第二段。
    // 本项目 identifier = "net.clawdao" → Manufacturer 会变成 "clawdao"，
    // 在「程序和功能」里显示成乱码似的短名，签名主体也对不上 CA 证书。
    //
    // ⚠ 期望值不是写死的字面量，而是**从 docs/features.md 的「发行主体」读出来**：
    //   发行主体 = ClawDao Labs（开源社区名义；对外不再写公司实体名）。
    //   ⇒ 安装器 / MSI（`bundle.publisher`）里显示的主体必须与之一致；
    //     写死字面量的话，主体改名时这里就会**静默过期**（2026-10-24 就是这个坑）。
    //
    //   历史：这一条曾经断言 `"DDN Team"`，而 `product-nature-statement.md` 里
    //   写的发行主体是「DDN Team（上海德万网络科技）」—— 那是**另一家公司**
    //   （DDN 区块链团队），与本商品发行主体无关 ⇒ 主体不一致，申诉会受影响。
    //   ⇒ 2026-10-24 统一过一版；2026-12-28 用户指令：对外统一写 **ClawDao Labs**。
    const publisher = (conf.bundle?.publisher || "").trim();
    assert.ok(publisher, "bundle.publisher 未设置 —— MSI 的 Manufacturer 会退化成 identifier 第二段 'clawdao'");
    assert.notEqual(
      publisher,
      "clawdao",
      "bundle.publisher 退化成 identifier 第二段了 —— 没显式设置",
    );

    const features = fs.readFileSync(path.join(monorepoRoot, "docs", "features.md"), "utf8");
    const seller = features.match(/\|\s*\*\*发行主体\*\*\s*\|\s*\*\*([^*]+)\*\*/);
    assert.ok(seller, "docs/features.md 里找不到「发行主体」一行 —— 主体判据的来源没了");
    assert.equal(
      publisher,
      seller[1].trim(),
      "bundle.publisher 与 docs/features.md 的「发行主体」不一致",
    );
  });

  it("Windows 构建脚本仍显式排除 MSI（v1.0.28 决定，勿静默放开）", () => {
    // 这条不是"希望它保持 nsis"，而是"如果有人改了 build 脚本里的
    // --bundles，这里会立刻失败并说明原因"，避免下次有人"顺手优化"时
    // 无意中打开一个已知会让 light.exe OOM 的路径。
    //
    // ⚠ 断言前必须先剥掉 `//` 注释 —— 否则任何一句"将来要重新试 msi"的
    // 说明文字都会被当成真实配置。2026-10-14 就被自己的注释误报过一次。
    //
    // ⚠⚠ 而且必须先按 `/\r?\n/` 切分。这个文件是 CRLF 的，`.` 在 JS 正则里
    // **不匹配行终止符 `\r`**，所以 `/\/\/.*$/` 在 CRLF 行尾永远匹配不上 ——
    // 注释一个都剥不掉，负向断言照样误报。第一个修正是把 `$` 去掉，第二个
    // 才是切分方式。两条都写在这儿是因为这类坑在本仓库出现过不止一次。
    const raw = fs.readFileSync(
      path.join(desktopRoot, "scripts", "ci", "build-win.mjs"),
      "utf8",
    );
    const code = raw
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, ""))
      .join("\n");

    assert.match(
      code,
      /--bundles["',\s]+bundles\b/,
      "build-win.mjs 不再传 --bundles —— 见 docs/guides/windows-installer-strategy.md §3.2",
    );
    // 默认必须是 nsis：MSI 只是"阻塞已解、待实测"，不是默认产物。
    // 换成默认产出 MSI 等于把一个没验证过的安装器路径推给用户。
    assert.match(
      code,
      /CLAWDAO_BUILD_WIN_BUNDLES\s*\|\|\s*"nsis"/,
      "build-win.mjs 的默认 bundles 必须是 nsis —— " +
        "MSI 尚未经过实测（docs/guides/windows-installer-strategy.md §4 阶段 1）",
    );
    assert.ok(
      !/CLAWDAO_BUILD_WIN_BUNDLES\s*\|\|\s*"msi"/.test(code),
      "MSI 不能是默认产物 —— 先跑一次真实构建确认 light.exe 不再 OOM。",
    );
  });
});

/**
 * signCommand 里那个脚本路径到底相对谁解析 —— 2026-10-14 的 MSI 实测踩出来的。
 *
 * 现象：`tauri build --bundles msi` 报 `failed to run node`，没有任何子进程输出。
 *   Running `node  scripts/ci/sign-windows-artifact.mjs <abs path>`
 *   Error: Cannot find module 'C:\...\apps\desktop\src-tauri\scripts\ci\sign-windows-artifact.mjs'
 *
 * 关键在于 tauri-bundler 的这段逻辑（bundle/windows/sign.rs）：
 *
 *     let cwd = std::env::current_dir()?;
 *     if path.exists() && path.is_relative() {
 *       cmd.arg(cwd.join(path));   // 只有"解析得通"才转绝对路径
 *     } else {
 *       cmd.arg(arg);               // 否则原样透传，交给 node 自己解析
 *     }
 *
 * 也就是说**路径写错不会立刻报错，只会在打包阶段变成一个看似无关的
 * `failed to run <program>`**（`output_ok()` 对非零退出只回这句话，
 * spawn 失败反而会给真正的 io 错误），而 Tauri 默认把子进程 stdout/stderr
 * 挂在 debug 级，不加 `-v` 一行都看不到。排查一次花了两次完整构建。
 *
 * 而 cwd 到底是什么？**不是**构建脚本传进去的 workspaceRoot
 * （build-win.mjs 给的是 apps/desktop），Tauri 在打包阶段会切到
 * **tauri 项目目录 src-tauri**。所以路径必须相对 src-tauri 写。
 *
 * 本组把这条钉死：脚本一旦被挪动，这里立刻红，而不是等到某次发版。
 */
describe("signCommand 的脚本路径按 tauri 项目目录（src-tauri）解析", () => {
  const signCommand = conf.bundle?.windows?.signCommand;
  const scriptArgs = (signCommand?.args ?? []).filter((a) => a !== "%1");

  it("args 里恰好有一个非 %1 的脚本路径", () => {
    assert.equal(
      scriptArgs.length,
      1,
      `期望 signCommand.args 里只有一个脚本路径，实得 ${JSON.stringify(scriptArgs)}。` +
        "多个脚本参数意味着有额外的路径需要按 src-tauri 一起校验。",
    );
  });

  it("该路径从 src-tauri 出发真实存在", () => {
    const scriptArg = scriptArgs[0];
    assert.ok(scriptArg, "signCommand.args 里没有脚本路径");
    // 必须相对 SRC_TAURI 解析 —— 这正是上面那段 exists() 判断用的 cwd。
    const resolved = path.resolve(SRC_TAURI, scriptArg);
    assert.ok(
      fs.existsSync(resolved),
      `signCommand 的脚本路径解析不到：${scriptArg} → ${resolved}\n` +
        `Tauri 打包时 cwd 是 tauri 项目目录（${SRC_TAURI}）。` +
        "路径写不对不会在配置校验阶段报错，只会在打包阶段变成 " +
        "`failed to run node`（且默认看不到任何子进程输出，要 `tauri build -v`）。",
    );
  });

  it("该路径从 src-tauri 解析后指向 apps/desktop/scripts/ci/", () => {
    const resolved = path.resolve(SRC_TAURI, scriptArgs[0]);
    assert.equal(
      path.dirname(resolved),
      path.join(desktopRoot, "scripts", "ci"),
      "签名脚本被挪到别的目录了 —— 同步改 tauri.conf.json 的 signCommand.args，" +
        "并更新 nsis-installer-regressions / 本文件里的相关说明。",
    );
  });

  it("cmd 是裸命令名 node（依赖 PATH），不是硬编码绝对路径", () => {
    // 换成绝对路径会把仓库位置写死进配置，换机器/换 CI runner 就断。
    // 换 node 全路径则会绑死 nvm；PATH 上有 node 是所有构建机的共同前提。
    assert.equal(signCommand.cmd, "node");
    assert.ok(
      !path.isAbsolute(signCommand.cmd),
      "signCommand.cmd 不该是绝对路径（会绑死构建机）。",
    );
  });
});