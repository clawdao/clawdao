# THIRD-PARTY NOTICES / 第三方组件声明

> **本文件不是完整 SBOM**，而是「**已经随发行包分发、且许可要求附声明**」的组件清单。
> 覆盖口径、未覆盖项与待办统一写在 §7 —— 请按那里声明的范围使用本文件。
>
> 主许可：[`LICENSE`](./LICENSE)（GNU AGPL-3.0-only）｜商业许可：[`LICENSE-COMMERCIAL.md`](./LICENSE-COMMERCIAL.md)

---

## 1. 一句话说清本文件的作用

ClawDao 以 **AGPL-3.0-only** 发布，但它**内嵌分发**了大量第三方代码与二进制（Bun 运行时、Pi Agent 引擎、飞书 SDK、PGlite 等）。
这些组件的许可与 ClawDao 自身的许可**互相独立**，且多数许可（MIT / BSD / Apache-2.0）**明文要求随分发附带版权声明与许可全文**。

本文件即为履行该义务而存在：**保留每一个被分发组件的版权行，并随发行包附带许可全文或指向。**

---

## 2. 发行包里到底有什么（覆盖范围的事实依据）

判断「某个组件是否进发行包」，依据 `apps/desktop/src-tauri/tauri.conf.json` 的 `bundle.resources`：

| 资源映射（tauri.conf.json） | 落到安装包的位置 | 内容 |
|---|---|---|
| `../../../packages/clawdao` | `embedded/agent-server` | agent-server sidecar 全部代码 **+ 内嵌 Bun 二进制** `bin/bun`（61,865,296 字节 ≈ 59 MiB，`bun --version` = **1.4.2**） |
| `resources/sidecars/im-gateway-generic` | `sidecars/im-gateway-generic` | IM gateway sidecar（含 `@larksuiteoapi/node-sdk`、`express`、`ws` 打包产物） |
| `resources/server-runtime` | `embedded/server-runtime` | **esbuild 单文件** `run.mjs`（164,699 字节），内嵌 §3 表 D 的 14 个 npm 包 |
| `../../../packages/web/src/skills` | `embedded/skills` | 全部内置技能（含第三方改编技能，署名见 [`packages/web/src/skills/ATTRIBUTION.md`](./packages/web/src/skills/ATTRIBUTION.md)） |
| （构建产物） | 前端 webview 资源 | `packages/web` 的 `dependencies` 由 Vite 打包进前端 JS bundle |

⇒ 因此：**`packages/*/dependencies` 里的运行时依赖 + 上述单文件 bundle 里的包 + skills 目录 = 本文件必须覆盖的最小集合。**

---

## 3. 依赖清单

> 表中「版本」取自本机 `node_modules/*/package.json`（= `yarn.lock` 解析结果）；
> 「版权行」逐字取自该包内的 LICENSE 文件，**上游没写版权行时如实标注**，不做编造。


### A. 随桌面安装包分发 —— 前端运行时依赖（`packages/web` 的 `dependencies`，由 Vite 打包进前端 JS bundle）

| 依赖 | 版本 | 许可证 | 版权行（取自包内 LICENSE） | 上游仓库 |
|---|---|---|---|---|
| `@ant-design/icons` | 6.2.5 | MIT | Copyright (c) 2018-present Ant UED, https://xtech.antfin.com/ | https://github.com/ant-design/ant-design-icons/tree/master/packages/icons-react |
| `@codemirror/commands` | 6.10.3 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://github.com/codemirror/commands |
| `@codemirror/lang-html` | 6.4.12 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://code.haverbeke.berlin/codemirror/lang-html |
| `@codemirror/lang-javascript` | 6.2.5 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://github.com/codemirror/lang-javascript |
| `@codemirror/lang-json` | 6.0.2 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://github.com/codemirror/lang-json |
| `@codemirror/lang-markdown` | 6.5.0 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://github.com/codemirror/lang-markdown |
| `@codemirror/search` | 6.7.1 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://code.haverbeke.berlin/codemirror/search |
| `@codemirror/state` | 6.6.0 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://github.com/codemirror/state |
| `@codemirror/view` | 6.43.0 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://code.haverbeke.berlin/codemirror/view |
| `@earendil-works/pi-coding-agent` | 1.3.0 | MIT | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/earendil-works/pi |
| `@electric-sql/pglite` | 0.4.5 | Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/electric-sql/pglite |
| `@headlessui/react` | 2.2.10 | MIT | Copyright (c) 2020 Tailwind Labs | https://github.com/tailwindlabs/headlessui |
| `@heroicons/react` | 2.2.0 | MIT | Copyright (c) Tailwind Labs, Inc. | https://github.com/tailwindlabs/heroicons |
| `@reduxjs/toolkit` | 2.11.2 | MIT | Copyright (c) 2018 Mark Erikson | https://github.com/reduxjs/redux-toolkit |
| `@tauri-apps/api` | 2.11.0 | Apache-2.0 OR MIT | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/tauri |
| `@tauri-apps/plugin-deep-link` | 2.4.9 | MIT OR Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/plugins-workspace |
| `@tauri-apps/plugin-dialog` | 2.7.0 | MIT OR Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/plugins-workspace |
| `@tauri-apps/plugin-fs` | 2.5.0 | MIT OR Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/plugins-workspace |
| `@tauri-apps/plugin-opener` | 2.5.4 | MIT OR Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/plugins-workspace |
| `@tauri-apps/plugin-shell` | 2.3.5 | MIT OR Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/plugins-workspace |
| `@tauri-apps/plugin-store` | 2.4.2 | MIT OR Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/tauri-apps/plugins-workspace |
| `@xterm/addon-fit` | 0.10.0 | MIT | Copyright (c) 2019, The xterm.js authors (https://github.com/xtermjs/xterm.js) | https://github.com/xtermjs/xterm.js/tree/master/addons/addon-fit |
| `@xterm/xterm` | 5.5.0 | MIT | Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js) | https://github.com/xtermjs/xterm.js |
| `@xyflow/react` | 12.10.2 | MIT | Copyright (c) 2019-2025 webkid GmbH | https://github.com/xyflow/xyflow |
| `@xyflow/system` | 0.0.76 | MIT | Copyright (c) 2019-2025 webkid GmbH | https://github.com/xyflow/xyflow |
| `antd` | 6.4.3 | MIT | Copyright (c) 2015-present Ant UED, https://xtech.antfin.com/ | https://github.com/ant-design/ant-design |
| `codemirror` | 6.0.2 | MIT | Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others | https://github.com/codemirror/basic-setup |
| `croner` | 10.0.1 | MIT | Copyright (c) 2015-2021 Hexagon <github.com/Hexagon> | https://github.com/hexagon/croner |
| `dompurify` | 3.4.7 | (MPL-2.0 OR Apache-2.0) | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/cure53/DOMPurify |
| `graphology` | 0.26.0 | MIT | Copyright (c) 2016-2021 Guillaume Plique (Yomguithereal) | https://github.com/graphology/graphology |
| `graphology-layout-forceatlas2` | 0.10.1 | MIT | Copyright (c) 2016-2021 Guillaume Plique (Yomguithereal) | https://github.com/graphology/graphology |
| `graphology-types` | 0.24.8 | MIT | Copyright (c) 2020-2021 Guillaume Plique (Yomguithereal) | https://github.com/graphology/graphology |
| `html2canvas` | 1.4.1 | MIT | Copyright (c) 2012 Niklas von Hertzen | git@github.com:niklasvh/html2canvas |
| `i18next` | 26.0.8 | MIT | Copyright (c) 2011-present i18next | https://github.com/i18next/i18next |
| `i18next-http-backend` | 4.0.0 | MIT | Copyright (c) 2020-present i18next | git@github.com:i18next/i18next-http-backend |
| `js-yaml` | 4.1.1 | MIT | Copyright (C) 2011-2015 by Vitaly Puzrin | nodeca/js-yaml |
| `jspdf` | 4.2.1 | MIT | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/parallax/jsPDF |
| `less` | 4.6.4 | Apache-2.0 | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/less/less.js |
| `lucide-react` | 1.17.0 | ISC | Copyright (c) 2026 Lucide Icons and Contributors | https://github.com/lucide-icons/lucide |
| `marked` | 18.0.4 | MIT | Copyright (c) 2018+, MarkedJS (https://github.com/markedjs/) | https://github.com/markedjs/marked |
| `pino` | 10.3.1 | MIT | Copyright (c) 2016-2025 Matteo Collina, David Mark Clements and the Pino contributors listed at <https://githu | https://github.com/pinojs/pino |
| `pino-pretty` | 13.1.3 | MIT | Copyright (c) 2019 the Pino team listed at https://github.com/pinojs/pino#the-team | ssh://git@github.com/pinojs/pino-pretty |
| `qrcode.react` | 4.2.0 | ISC | Copyright (c) 2015, Paul O’Shannessy | https://github.com/zpao/qrcode.react |
| `react` | 19.2.5 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates. | https://github.com/facebook/react |
| `react-dom` | 19.2.5 | MIT | Copyright (c) Meta Platforms, Inc. and affiliates. | https://github.com/facebook/react |
| `react-i18next` | 17.0.6 | MIT | Copyright (c) 2015-present i18next | https://github.com/i18next/react-i18next |
| `react-markdown` | 10.1.0 | MIT | Copyright (c) Espen Hovlandsdal | remarkjs/react-markdown |
| `react-redux` | 9.2.0 | MIT | Copyright (c) 2015-present Dan Abramov | github:reduxjs/react-redux |
| `react-vertical-timeline-component` | 4.0.0 | UNKNOWN | Copyright (c) 2016 Stéphane Monnot | — |
| `rehype-raw` | 7.0.0 | MIT | Copyright (c) 2016 Titus Wormer <tituswormer@gmail.com> | rehypejs/rehype-raw |
| `rehype-sanitize` | 6.0.0 | MIT | Copyright (c) 2016 Titus Wormer <tituswormer@gmail.com> | rehypejs/rehype-sanitize |
| `rehype-stringify` | 10.0.1 | MIT | Copyright (c) Titus Wormer | https://github.com/rehypejs/rehype/tree/main/packages/rehype-stringify |
| `remark-breaks` | 4.0.0 | MIT | Copyright (c) 2017 Titus Wormer <tituswormer@gmail.com> | remarkjs/remark-breaks |
| `remark-gfm` | 4.0.1 | MIT | Copyright (c) Titus Wormer <tituswormer@gmail.com> | remarkjs/remark-gfm |
| `remark-parse` | 11.0.0 | MIT | Copyright (c) 2014 Titus Wormer <tituswormer@gmail.com> | https://github.com/remarkjs/remark/tree/main/packages/remark-parse |
| `remark-rehype` | 11.1.2 | MIT | Copyright (c) Titus Wormer <tituswormer@gmail.com> | remarkjs/remark-rehype |
| `sigma` | 4.0.6 | MIT | Copyright (C) 2012-2026, Alexis Jacomy, Guillaume Plique, Benoît Simard https://www.sigmajs.org | http://github.com/jacomyal/sigma.js |
| `turndown` | 7.2.4 | MIT | Copyright (c) 2017 Dom Christie | https://github.com/mixmark-io/turndown |
| `unified` | 11.0.5 | MIT | Copyright (c) 2015 Titus Wormer <tituswormer@gmail.com> | unifiedjs/unified |
| `uuid` | 14.0.0 | MIT | Copyright (c) 2010-2020 Robert Kieffer and other contributors | https://github.com/uuidjs/uuid |
| `zod` | 4.4.3 | MIT | Copyright (c) 2025 Colin McDonnell | https://github.com/colinhacks/zod |

### B. 随桌面安装包分发 —— agent-server sidecar 依赖（`packages/clawdao` 的 `dependencies`）

| 依赖 | 版本 | 许可证 | 版权行（取自包内 LICENSE） | 上游仓库 |
|---|---|---|---|---|
| `@earendil-works/pi-ai` | 1.3.0 | MIT | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/earendil-works/pi |
| `bun` | 1.4.3 | MIT | 无独立版权行（许可全文见 `third_party/licenses/`） | https://github.com/oven-sh/bun |
| `hono` | 4.13.13 | MIT | Copyright (c) 2021 - present, Yusuke Wada and Hono contributors | https://github.com/honojs/hono |
| `unpdf` | 2.2.3 | MIT | Copyright (c) 2023-PRESENT Johann Schopplich | https://github.com/unjs/unpdf |

### C. 随桌面安装包分发 —— IM gateway sidecar 依赖（`packages/im-gateway-generic` 的 `dependencies`）

| 依赖 | 版本 | 许可证 | 版权行（取自包内 LICENSE） | 上游仓库 |
|---|---|---|---|---|
| `@larksuiteoapi/node-sdk` | 1.65.0 | MIT | Copyright (c) 2022 Lark Technologies Pte. Ltd. | https://github.com/larksuite/node-sdk |
| `express` | 5.2.1 | MIT | Copyright (c) 2009-2014 TJ Holowaychuk <tj@vision-media.ca> | expressjs/express |
| `ws` | 8.21.0 | MIT | Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com> | https://github.com/websockets/ws |

### D. 内嵌进 `embedded/server-runtime/run.mjs` 的包（esbuild 打成单文件，随安装包分发）

| 依赖 | 版本 | 许可证 | 版权行（取自包内 LICENSE） | 上游仓库 |
|---|---|---|---|---|
| `@guiiai/logg` | 1.2.11 | MIT | Copyright (c) 2024 GuiiAI | https://github.com/guiiai/logg |
| `@moeru/eventa` | 1.0.0-beta.3 | MIT | Copyright (c) 2025 RainbowBird | https://github.com/moeru-ai/eventa |
| `@moeru/std` | 0.1.0-beta.17 | MIT | Copyright (c) 2025 Moeru AI | https://github.com/moeru-ai/std |
| `@proj-airi/plugin-protocol` | 0.9.0 | MIT | Copyright (c) 2024-PRESENT Neko Ayaka | https://github.com/moeru-ai/airi |
| `@proj-airi/server-runtime` | 0.9.0 | MIT | Copyright (c) 2024-PRESENT Neko Ayaka | https://github.com/moeru-ai/airi |
| `@proj-airi/server-shared` | 0.9.0 | MIT | Copyright (c) 2024-PRESENT Neko Ayaka | https://github.com/moeru-ai/airi |
| `crossws` | 0.4.5 | MIT | Copyright (c) Pooya Parsa <pooya@pi0.io> | h3js/crossws |
| `error-stack-parser` | 2.1.4 | MIT | Copyright (c) 2017 Eric Wendelin and other contributors | https://github.com/stacktracejs/error-stack-parser |
| `h3` | 2.0.1-rc.21 | MIT | Copyright (c) Pooya Parsa <pooya@pi0.io> | h3js/h3 |
| `nanoid` | 3.3.12 | MIT | Copyright 2017 Andrey Sitnik <andrey@sitnik.ru> | ai/nanoid |
| `rou3` | 0.8.1 | MIT | Copyright (c) Pooya Parsa <pooya@pi0.io> | h3js/rou3 |
| `srvx` | 0.11.15 | MIT | Copyright (c) Pooya Parsa <pooya@pi0.io> | h3js/srvx |
| `stackframe` | 1.3.4 | MIT | Copyright (c) 2017 Eric Wendelin and other contributors | https://github.com/stacktracejs/stackframe |
| `superjson` | 2.2.6 | MIT | Copyright (c) 2020 Simon Knott and superjson contributors | https://github.com/blitz-js/superjson |

---

## 4. 重点组件逐条说明（含「包内缺 LICENSE」的补齐）

### 4.1 `@earendil-works/pi-coding-agent` 1.3.0 / `@earendil-works/pi-ai` 1.3.0 —— MIT

| 项目 | 内容 |
|---|---|
| 许可 | **MIT**（两包 `package.json` 的 `license` 字段均为 `MIT`） |
| 上游仓库 | https://github.com/earendil-works/pi |
| 版权行（上游 `LICENSE` 逐字） | `MIT License` / `Copyright (c) 2026 Earendil Inc.` |
| 包内是否有 LICENSE | **没有**。两包 `package.json` 的 `files` 字段分别是 `["dist","docs","examples","schemas","containerization.md","CHANGELOG.md"]` 与 `["dist","README.md"]` ⇒ **LICENSE 未随包发布** |
| 履约方式 | MIT 要求「随软件的所有副本附带上述版权声明与许可声明」⇒ 因上游未随包附带，本文件**代为补齐**：版权行见上，许可全文见 §6.1（本文件已内嵌 MIT 全文），与上游 `LICENSE` 逐字一致（取自 `https://raw.githubusercontent.com/earendil-works/pi/main/LICENSE`） |
| 是否进发行包 | **是**（`pi-coding-agent` 由前端 bundle 内联；`pi-ai` 随 agent-server sidecar 分发） |

⚠️ **与初始调研假设不符的一处，如实更正**：任务上下文推测版权人为「Mario Zechner」，
但 **上游 `LICENSE` 实际写的是 `Copyright (c) 2026 Earendil Inc.`**（仓库已归属 Earendil Inc.）。
本文件按**实测上游文本**记录，未沿用推测。

### 4.2 `@proj-airi/server-runtime` / `server-sdk` / `server-shared` / `plugin-protocol` 0.9.0 —— MIT

| 项目 | 内容 |
|---|---|
| 许可 | **MIT**，包内自带 `LICENSE`：`Copyright (c) 2024-PRESENT Neko Ayaka` |
| 上游仓库 | https://github.com/moeru-ai/airi |
| 是否进发行包 | **是**。`server-runtime` / `server-shared` / `plugin-protocol` 被 esbuild 打进 `embedded/server-runtime/run.mjs`（随安装包分发）；`server-sdk` 是 `packages/web` 的 **devDependency**，不单独分发，但同一 `run.mjs` bundle 里可见其上游同族代码路径 |

⚠️ 顺带查实：该 bundle **不只**内嵌 `@proj-airi/*`，还内嵌了 `@moeru/eventa`、`@moeru/std`、`@guiiai/logg`、`crossws`、`h3`、`srvx`、`rou3`、`superjson`、`nanoid`、`stackframe`、`error-stack-parser`（**全部 MIT**，版权行见 §3 表 D）。任务只点名了 `@proj-airi`，**实际被分发的是 14 个包**，本文件按实际清单登记。

### 4.3 `@larksuiteoapi/node-sdk` 1.65.0 —— MIT（不是 MPL）

| 项目 | 内容 |
|---|---|
| 许可 | **MIT**（包内 `LICENSE`: `Copyright (c) 2022 Lark Technologies Pte. Ltd.`） |
| 上游仓库 | https://github.com/larksuite/node-sdk |
| 是否进发行包 | **是**（`packages/im-gateway-generic` 运行时依赖，随 IM gateway sidecar 分发） |

⚠️ 任务上下文推测它可能是 MPL 系，**实测为 MIT**，按实测记录。

### 4.4 `@electric-sql/pglite` 0.4.5 —— Apache-2.0

| 项目 | 内容 |
|---|---|
| 许可 | **Apache-2.0**（包内 `LICENSE` 为标准 Apache-2.0 全文，但**缺 APPENDIX 段**，无独立 NOTICE 文件） |
| 上游仓库 | https://github.com/electric-sql/pglite |
| 本文件附带 | Apache-2.0 **官方规范全文**（202 行，取自 `https://www.apache.org/licenses/LICENSE-2.0.txt`）→ [`third_party/licenses/Apache-2.0.txt`](./third_party/licenses/Apache-2.0.txt) |
| NOTICE 义务 | Apache-2.0 §4(d) 仅在「Work 含 NOTICE 文件」时要求转交其内容；**该包无 NOTICE** ⇒ 本处义务不触发（已核实包内只有 `LICENSE` / `README.md` / `dist` / `package.json`） |
| 是否进发行包 | **是**（`packages/web` 运行时依赖，打进前端 bundle） |

### 4.5 `dompurify` 3.4.7 —— `(MPL-2.0 OR Apache-2.0)` ⇒ **本项目选择 Apache-2.0**

| 项目 | 内容 |
|---|---|
| 许可（双选） | 上游声明 `(MPL-2.0 OR Apache-2.0)`，被许可人可择一遵守 |
| 本项目选择 | **Apache-2.0**（理由：MPL-2.0 是**按文件的弱 copyleft**，会带来「修改过的 MPL 文件须公开源码」的持续义务；Apache-2.0 为纯宽松许可，对 AGPL 主体的商用闭环最省事。DOMPurify 包内 `LICENSE` 实际附的就是 Apache-2.0 全文） |
| 上游仓库 | https://github.com/cure53/DOMPurify |
| 版权主体 | Cure53（上游 LICENSE 为 Apache 标准全文 + 未附独立版权行；`package.json` 的 `author` 指 Cure53） |
| 是否进发行包 | **是**（`packages/web` 运行时依赖，用于 Markdown HTML 消毒） |

### 4.6 `lightningcss` 1.32.0 —— MPL-2.0（**仅构建期，不进发行包**）

| 项目 | 内容 |
|---|---|
| 许可 | **MPL-2.0**（包内 `LICENSE` 为 MPL-2.0 全文，373 行） |
| 是否进发行包 | **否**。它**未被任何 `package.json` 直接依赖**，是构建链的传递依赖；只在构建期压缩/转换 CSS，产物是编译后的 CSS 文本 ⇒ **MPL-2.0 的源码开放义务不触发**（MPL 的义务附着在「MPL 覆盖的源文件及其修改版的传播」上，与构建工具的产出无关） |
| 本文件附带 | 若未来把 lightningcss 打进发行包（例如运行时转换 CSS），必须改为附带 MPL-2.0 全文与源码可得性说明 → [`third_party/licenses/MPL-2.0.txt`](./third_party/licenses/MPL-2.0.txt) 已预置 |

### 4.7 Bun 运行时（内嵌二进制 1.4.2 + npm 包 `bun` 1.4.3）

| 项目 | 内容 |
|---|---|
| 被分发的二进制 | `packages/clawdao/bin/bun`（59 MiB，`bun --version` = **1.4.2**），经 `bundle.resources` 进安装包 |
| npm 包 `bun@1.4.3` | 只是**下载器/安装器**（`bin/` + `install.js`），`license: MIT`；真正运行的二进制来自 Bun 官方发行版 |
| Bun 自身许可 | **MIT**（上游 `LICENSE.md` 首行即 `Bun itself is MIT-licensed.`）⚠️ 该文件**未列具体版权行/年版权人**，故本文件不编造，只如实引用其许可文件 |
| 附带的许可文件 | [`third_party/licenses/Bun-LICENSE.md`](./third_party/licenses/Bun-LICENSE.md)（逐字取自 `https://raw.githubusercontent.com/oven-sh/bun/main/LICENSE.md`，128 行） |
| ⚠️ **必须人工复核的一项** | 该文件明确：Bun **静态链接 JavaScriptCore（及 WebKit），其为 LGPL-2**，并给出 LGPL-2 的 relink 义务与 Bun 提供的 relink 路径（`https://github.com/oven-sh/webkit`）。**LGPL-2 静态链接是否构成本项目的合规义务，取决于「Bun 二进制是独立可执行程序还是与本项目代码静态合成」** —— 本项目是**把原版 bun 二进制作为独立文件随包分发**（不做静态合成），按 LGPL 通行解释属「独立程序聚合」，义务不落在本项目代码上；但这是**法律判断，需执业律师确认**（见 §7）。 |

---

## 5. copyleft 组件与义务（本项目必须持续盯的清单）

| 组件 | 许可 | 是否随发行包分发 | 义务现状 |
|---|---|---|---|
| `dompurify` | MPL-2.0 **OR** Apache-2.0 | 是 | **已选 Apache-2.0 规避**；若将来改用 MPL-2.0 分支，需公开被修改的 MPL 文件 |
| `lightningcss` | MPL-2.0 | 否（构建期） | 不触发 |
| Bun（JavaScriptCore/WebKit 部分） | LGPL-2 | 是（独立二进制） | ⚠️ 需律师确认（§4.7） |
| Rust crates：`cssparser` 0.36.0 / `cssparser-macros` 0.6.1 / `selectors` 0.36.1 / `dtoa-short` 0.3.5 / `option-ext` 0.2.0 | MPL-2.0 | 若被链接则进 Rust 二进制 | 均为**未修改的上游 crate**；MPL-2.0 对未修改文件的义务是「保留声明 + 告知源码位置」⇒ 源码位置 = crates.io 对应版本 + 本项目 `apps/desktop/src-tauri/Cargo.lock` 锁定的版本号；⚠️ **是否真的被链接进桌面二进制未逐条验证**（待办，见 §7） |
| 扫描结果 | — | — | `node_modules` 全量扫 `GPL / LGPL / SSPL / OSL` 系许可：**0 命中**（`grep -rl --include=package.json`）；Rust 侧 `Cargo.lock` 832 crates 中**未发现 GPL/AGPL/SSPL**，copyleft 仅上述 5 个 MPL-2.0 |

---

## 6. 许可全文

### 6.1 MIT License（适用于 §3 表中所有标 MIT 的组件，版权行以表内为准）

```
MIT License

Copyright (c) <year> <copyright holders — 见 §3 各组件「版权行」列>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

⭐ 上面第一行的 `Copyright (c) <year> <copyright holders>` 是 MIT 的**标准占位**，
不是又一处待填 —— **真正的版权行逐条列在 §3 的表里**（每个组件一行，逐字取自其 LICENSE）。

### 6.2 其他许可全文（随包附带）

| 许可 | 文件 | 行数 |
|---|---|---|
| Apache License 2.0 | [`third_party/licenses/Apache-2.0.txt`](./third_party/licenses/Apache-2.0.txt) | 202 |
| Mozilla Public License 2.0 | [`third_party/licenses/MPL-2.0.txt`](./third_party/licenses/MPL-2.0.txt) | 373 |
| Bun（含 JavaScriptCore / LGPL-2 说明与依赖表） | [`third_party/licenses/Bun-LICENSE.md`](./third_party/licenses/Bun-LICENSE.md) | 128 |

---

## 7. 覆盖范围、已知缺口与待办（**请按此范围使用本文件**）

### 7.1 本文件**已覆盖**

- `packages/web` / `packages/clawdao` / `packages/im-gateway-generic` 的**全部直接运行时依赖**（§3 表 A/B/C）；
- `embedded/server-runtime/run.mjs` **实际内嵌**的 14 个包（§3 表 D，逐包核对过 bundle 里的 `node_modules/...` 注释路径）；
- 内嵌 Bun 二进制与 npm 包 `bun`（§4.7）；
- 内置技能目录（指向已有的 `ATTRIBUTION.md`，其中 `moltbook` 技能的 `package.json` 自带 `license: MIT`，未被本单改动）。

### 7.2 本文件**未覆盖**（明确写出，不要当成已合规）

1. **传递依赖（transitive deps）未逐条登记** —— 只登记「直接依赖 + 已确认被内嵌进单文件的包」。
   前端 bundle 与 sidecar 打包产物中实际还包含数百个传递依赖（绝大多数 MIT）。
   ⇒ 待办：引入 `license-checker` / `pnpm licenses` / `cargo-deny` / `cargo-about` 生成**完整 SBOM** 并落盘为 `third_party/sbom.json`。
2. **Rust 侧 832 个 crates 未逐条登记** —— 本机静态解析到 709 个（`vendor/` + `~/.cargo/registry`），其中 MPL-2.0 5 个（§5），其余以 `MIT OR Apache-2.0` 系列为主；
   ⚠️ 另有 **261 个 crate 在本机无法解析到源码**（`UNKNOWN`），且**「是否被真正链接进桌面二进制」未用 `cargo tree -e normal` 逐条验证**。
3. **分发形态未在 CI 里被守住** —— 目前没有任何测试断言「`bundle.resources` 新增内容 ⇒ THIRD_PARTY_NOTICES 必须更新」。
   ⇒ 待办（建议）：加一条守卫，比对 `tauri.conf.json` 的 `resources` 与本文件表格，缺项即红。

### 7.3 需**人工/律师确认**的事项（本助手不下结论）

| # | 事项 | 为什么需要人判 |
|---|---|---|
| 1 | **Bun 内嵌二进制的 LGPL-2（JavaScriptCore）义务** | 「独立程序聚合」vs「衍生作品」是法律判断，取决于分发方式与用户替换可能；本文件只如实披露事实（§4.7） |
| 2 | **Edge TTS / 微软未公开接口的商用条款** | Edge TTS 使用的是微软未公开文档化的端点，**不存在公开商用授权文本**；AGPL 开源化后「商用用户」范围扩大，该风险敞口随之扩大（与另一单的 ToS/隐私政策需联合评估） |
| 3 | **`selectors` / `cssparser` 等 5 个 MPL-2.0 crate 是否真被链接** | 需 `cargo tree -e normal --target <三平台>` 实测；本单只做了许可解析 |
| 4 | **AGPL-3.0 与「商业闭源」并存的法律结构** | 双许可（AGPL + 商业许可）要求权利人对代码有完整著作权。**若存在未签署贡献者许可协议（CLA）的外部贡献，权利人无法对那部分代码发放商业许可** ⇒ 需核查 git 历史贡献者，必要时补 CLA/DCO 追溯。 |
