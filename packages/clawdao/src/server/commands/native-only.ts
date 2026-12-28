/**
 * Tauri **原生能力**命令清单 —— 浏览器形态下**设计上**不可用。
 *
 * ⭐ 这张表是「原生增强」的**唯一**事实来源：前端在 web 形态下应当
 *   **条件隐藏**这些功能（而不是调用后拿到一个错误）。
 *   plan 076 §3.3 把它定性为「Tauri 形态的可选增强」。
 *
 * ⭐⭐ **为什么单独一个文件**（2026-10-23）：
 *   它曾住在 `registry.ts` 里，而远端把注册表推到 **839 行** ⇒ 撞仓里 800 行的
 *   硬阻断（`check-file-length.mjs`）⇒ 而这张表**与命令实现无关**
 *   （它列的是「**Tauri 侧**才有的能力」）⇒ 拆出来正好。
 *
 *   ⚠️⚠️ **形状不能改**：生成器（`scripts/gen-gateway-commands.mjs`）与
 *   前端守卫（`packages/web/src/services/__tests__/gatewayCommands.test.ts`）
 *   都用**正则**从源码里抠这张表 ⇒
 *   ① 必须保持 `new Set([ ... ])` 的形状、条目用**单引号**；
 *   ② **注释里不能出现带单引号的命令名** —— 正则会连注释一起抠
 *      （plan 076 已实测踩过：注释里写一个带引号的命令名，
 *      真条目删了生成出来的路由表里它还在 ⇒ 静默漂移）。
 */

/**
 * Tauri **原生能力**命令 —— 浏览器形态下**设计上**不可用。
 *
 * ⭐ 这张表是「原生增强」的**唯一**事实来源：前端在 web 形态下应当
 *   **条件隐藏**这些功能（而不是调用后拿到一个错误）。
 *   plan 076 §3.3 把它定性为「Tauri 形态的可选增强」。
 */
export const NATIVE_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  // 托盘 / 窗口
  'update_tray_menu',
  'show_main_window',
  'hide_main_window',
  'set_character_avatar_state',
  'get_character_avatar_state',
  // 浮窗
  'toggle_overlay',
  'show_overlay',
  'hide_overlay',
  // 截屏
  'capture_screen',
  'capture_area',
  // 语音唤醒
  'voice_start_wake_word_listening',
  'voice_stop_wake_word_listening',
  // 数字人
  'start_real_avatar_service',
  'stop_real_avatar_service',
  'synthesize_real_avatar_video',
  // IM 网关
  'im_gateway_start',
  'im_gateway_stop',
  // ⭐ IM 网关的**状态查询**同理：它查的是 `state.im_gateway`（Rust 托管的
  //   网关运行时）⇒ 浏览器形态下没有这个服务可查 ⇒ 一并归原生能力。
  'im_gateway_get_status',
  'im_gateway_list_statuses',
  // ⭐ 重启**桌面应用**：`app.restart()` 是 Tauri 2 内建能力（debug 下是
  //   「bounce agent-server + reload webviews」）⇒ 浏览器形态没有「应用」
  //   可重启 ⇒ 归原生能力（前端应条件隐藏）。
  'restart_app',
  // ⭐ A12 诊断命令：查「主窗口当前加载的是哪个 origin」—— 那是 Tauri 窗口
  //   的属性 ⇒ 浏览器形态没有 ⇒ 归原生能力。
  'get_main_window_url',
  // ⭐ pi gateway 的进程级操作：浏览器形态下 sidecar **自己就是** gateway
  //   ⇒ 「停掉它」= 停掉用户正在用的服务 ⇒ 属桌面端专属。
  'gateway_stop',
  'gateway_restart',
  // ⭐⭐ v1.0.33 fix-20：桌面端**本地 sidecar 的状态**。
  //   状态在 Rust 内存里（`ServiceInfo.error` 存着启动失败的真因）
  //   ⇒ 浏览器形态没有这个概念 ⇒ 原生能力。
  //   前端用它把「403 Invalid token」换成**人话**（本地服务没起来 + 真因）。
  'gateway_get_status',
  // ⭐⭐⭐ `gateway_get_token` —— **取 token 的命令不能走「需要 token 的通道」**。
  //
  // 2026-10-22 实测到的真 bug（Windows，桌面端白屏 + 浏览器端 Out of Memory）：
  //   前端 `services/tauri.ts` 的 `getWebAuthToken()` 要拿 token ⇒ 它调
  //   `invoke(gateway_get_token)` ⇒ 路由表说这条「sidecar 已实现」⇒
  //   **走 HTTP**（`POST /api/tauri/gateway_get_token`）⇒ 而这条 HTTP 路由
  //   **过 authMiddleware（要 token）** ⇒ 前端为了拿 token 又去拿 token ⇒
  //   **自己依赖自己 ⇒ 无限递归**。
  //   症状：渲染进程同步死循环，以 ~500 MB/s 分配（实测 1s 551MB → 7s 3189MB），
  //   10 秒内被 Chromium OOM 杀掉 ⇒ 桌面端窗口永远白着、A12 的 IPC 探针
  //   （模块加载期就跑）永远报不回来 ⇒ 日志里「IPC 自检未通过 ⇒ 页面没加载」。
  //
  // ⇒ 取 token 必须**绕开**这条通道：桌面端走**原生 IPC**（Rust 侧有
  //   `GatewayService::get_token()`），浏览器端**根本不需要 token**
  //   （gateway 发 HTML 时已经种下 HttpOnly 会话 cookie，plan 076 W1）。
  // ⚠️⚠️ 上面那段注释里**不能出现带单引号的命令名** —— 生成器
  //   `scripts/gen-gateway-commands.mjs` 靠 `/'([a-z_0-9]+)'/g` 从**本块
  //   整段文本**里抠命令名（**注释也算**）⇒ 注释里写一个带单引号的命令名，
  //   就算把下面那条真条目删了，生成出来的路由表里**它还在** ⇒ 静默漂移
  //   （2026-10-22 实测踩到）。本块里提到命令名一律用反引号。
  'gateway_get_token',
  // ⭐ 唤醒词服务是**原生音频能力**（state.wake_word）⇒ 浏览器形态没有 ⇒
  //   「条件隐藏」比「调用后报错」更贴近真相。
  'voice_set_wake_word_text',
  'voice_set_wake_word_threshold',
  'voice_is_wake_word_listening',
  'voice_load_keyword_model',
  'voice_session_get_state',
  'voice_session_set_state',
  'voice_session_get_source',
  // ⭐ 数字形象服务由 **Rust 的 docker manager** 托管（与 sidecar 的 sandbox
  //   不是同一套）⇒ 浏览器形态下没有这个服务。
  'get_real_avatar_prerequisites',
  'get_real_avatar_service_status',
  'query_real_avatar_synthesis',
  'train_real_avatar_model',
  // ⭐ 桌面端的 auth loopback 端口（浏览器形态没有独立的桌面端）。
  'get_desktop_auth_port',
  // ⭐ 文件监听靠 **Tauri 事件**回传（file:watcher:created）⇒ 浏览器形态收不到。
  'start_file_watcher',
  'stop_file_watcher',
  // ⭐ Rust 的**项目进程登记表**（浏览器形态的 sidecar 没有这张表）。
  'process_registry_kill',
  // ⭐ 虚拟摄像头（`vc_start`/`vc_stop`/`vc_status`）已随 `virtual_camera/`
  //   整个模块删除（plan 076 W6）—— 实测那 3 条全是 stub：
  //   `vc_start`/`vc_stop` 恒返回 "not yet implemented"，
  //   `vc_status` 恒返回 `{"available":false}` ⇒ 零功能损失。
  //   ⇒ 这里**不再**列出它们（表要反映**真实存在**的命令）。
  // ── v1.0.33 fix-16：前端在用、但浏览器形态**设计上不可用**的命令 ─────
  //
  // ⭐ 这批命令以前既不在「已实现」也不在「原生能力」表里 ⇒ 浏览器形态
  //   gateway 回 501 ⇒ 前端 `webInvoke()` 把内部哨兵对象当返回值吐出去
  //   ⇒ 任何把它当数据用的地方都会炸（实测：工作区根目录变对象 ⇒
  //   「空间」页 React error #31）。
  // ⇒ 现在**逐条归类**：能在 sidecar 做的已实现在上面（宿主环境信息族），
  //   剩下的**逐条**归到这里 ⇒ 前端可以条件隐藏，gateway 也给出 503
  //   而不是 501。
  //
  // ── 角色叠加层（透明浮窗，浏览器形态没有窗口）──
  'show_character_overlay',
  'hide_character_overlay',
  'toggle_character_overlay',
  'resize_character_overlay',
  'get_character_overlay_bounds',
  'move_character_overlay_by_delta',
  // ── 开发者工具（WebView 专属）──
  'toggle_devtools',
  // ── 窗口关闭确认（桌面端窗口事件）──
  'confirm_close_window',
  // ── 应用更新（Tauri updater 插件：读设置 / 检查 / 下载 / 安装）──
  'check_app_update',
  'download_app_update',
  'install_app_update',
  'get_update_settings',
  'set_update_settings',
  // ── 流式 HTTP 代理（依赖 Tauri Channel 逐块回传）──
  'proxy_http_request_stream',
  // ── Edge TTS（Rust 侧调 Windows/系统语音引擎）──
  'edge_tts_synthesize',
  'edge_tts_list_voices',
  // ── 屏幕录制授权（macOS TCC：只有桌面端能探测/申请/跳系统设置）──
  // ⚠️ 注释里**不能**出现带单引号的命令名（生成器的正则连注释一起抠）。
  'screen_recording_permission',
  'request_screen_recording',
  'open_screen_recording_settings',
  'reset_screen_recording_permission',
  // ── 端侧 MiniCPM-o 4.5 全双工语音运行时（plan 197 A 线，原生子进程管理）──
  'omni_voice_probe',
  'omni_voice_start',
  'omni_voice_stop',
  // plan 197 §34 —— 空闲保活（release）+ 后台预热（prewarm）
  'omni_voice_release',
  'omni_voice_prewarm',
  'omni_hardware_probe',
  'omni_download_status',
  'omni_download_start',
  'omni_download_cancel',
  'omni_cloud_config_get',
  'omni_cloud_config_set',
]);
