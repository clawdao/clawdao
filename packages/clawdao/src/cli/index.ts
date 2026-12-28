#!/usr/bin/env bun
/**
 * ClawDao CLI 主入口（跑在 Bun 上）。
 *
 * 由 `bin/clawdao.mjs`（node shim）spawn 过来 —— 它负责定位捆绑的 bun，
 * 本文件负责**命令分派**。
 *
 * ⭐ 命令表见 plan 076 §3.2；`agent` 的完整能力定义见 plan 076 §3.4。
 */

import { agentRun, type AgentOptions } from './commands/agent';
import { desktopRun } from './commands/desktop';
import {
  gatewayLogs,
  gatewayRestart,
  gatewayStart,
  gatewayStatus,
  gatewayStop,
} from './commands/gateway';
import { doctor } from './commands/doctor';
import {
  daemonStatus,
  installDaemon,
  uninstallDaemon,
  type DaemonCommandResult,
} from './daemon';
import { mcpCommand } from './commands/mcp';
import {
  configCommand,
  employeeCommand,
  onboard,
  projectCommand,
  sandboxCommand,
  sessionCommand,
  skillCommand,
} from './commands/misc';
import { getPackageVersion } from '../package-info';

/**
 * ⭐ 版本号 —— **从本库自己的 package.json 读**，不写死。
 *
 * 之前这里是 `const VERSION = '1.0.34'`（写死）⇒ v1.0.35 / v1.0.36 / v1.0.37
 * 三次发版都没改 ⇒ `clawdao version` 报的是三个版本之前的号。
 * ⇒ 现在走 `src/package-info.ts` 的唯一实现 ⇒ **代码与库版本不可能有偏差**。
 */
const VERSION = getPackageVersion();

/**
 * 打印 daemon 命令的结果并转成退出码。
 *
 * ⭐ 退出码**就是**结果里的 code ⇒ 调用方（`clawdao daemon install`）失败时
 *   CI / 脚本能直接判负，不用去解析 stdout。
 */
function runDaemonCommand(result: DaemonCommandResult): number {
  if (result.code === 0) console.log(result.message);
  else console.error(result.message);
  return result.code;
}

interface ParsedArgs {
  positional: string[];
  flags: Map<string, string[]>;
}

/** 解析 `--key value` / `--flag` / `-m value`。 */
function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      if (eq >= 0) {
        push(flags, body.slice(0, eq), body.slice(eq + 1));
        i += 1;
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        push(flags, body, next);
        i += 2;
      } else {
        push(flags, body, 'true');
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length === 2) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        push(flags, arg.slice(1), next);
        i += 2;
      } else {
        push(flags, arg.slice(1), 'true');
        i += 1;
      }
      continue;
    }
    positional.push(arg);
    i += 1;
  }
  return { positional, flags };
}

function push(flags: Map<string, string[]>, key: string, value: string): void {
  const list = flags.get(key) ?? [];
  list.push(value);
  flags.set(key, list);
}

const one = (p: ParsedArgs, ...keys: string[]): string | undefined => {
  for (const k of keys) {
    const v = p.flags.get(k);
    if (v && v.length) return v[v.length - 1];
  }
  return undefined;
};

const many = (p: ParsedArgs, key: string): string[] => p.flags.get(key) ?? [];

const bool = (p: ParsedArgs, ...keys: string[]): boolean | undefined => {
  for (const k of keys) {
    const v = p.flags.get(k);
    if (v && v.length) return v[v.length - 1] !== 'false';
  }
  return undefined;
};

/**
 * 各名词的用法提示（`clawdao <noun> --help` 时打印）。
 *
 * ⭐ 目的：让「查帮助」永远不会变成「执行命令」。
 */
const NOUN_USAGE: Record<string, string> = {
  desktop: '  clawdao desktop            拉起 Tauri 壳（托盘/浮窗/快捷键/Updater/深链）',
  gateway:
    '  clawdao gateway start       起 gateway（托管前端 + 开浏览器）\n' +
    '  clawdao gateway stop        停 gateway\n' +
    '  clawdao gateway status      看状态\n' +
    '  clawdao gateway logs        看日志',
  doctor:
    '  clawdao doctor              体检（Node/Bun/Docker/沙箱/端口/配置/迁移）\n' +
    '  clawdao doctor --json       机器可读输出',
  agent: '  clawdao agent -m "说点什么"   驱动一个员工/CEO 会话（完整能力）',
  onboard: '  clawdao onboard             首次安装引导',
  config: '  clawdao config get|set|list|path',
  sandbox: '  clawdao sandbox status|image rebuild|exec',
  employee: '  clawdao employee list|show',
  session: '  clawdao session list|show|rm',
  mcp:
    '  clawdao mcp list                                  列用户清单里的 MCP server\n' +
    '  clawdao mcp add <id> --url <url> --bearer-token-env-var <VAR> [--env <VAR>=<value>]\n' +
    '  clawdao mcp remove <id>                            删除一条（连 env 一起清）\n' +
    '  clawdao mcp tools | call <tool> [jsonArgs]         工具清单 / 调一个工具（需 gateway）',
  skill: '  clawdao skill list|show',
  project: '  clawdao project list|run|stop',
  daemon:
    '  clawdao daemon install     注册开机自启（launchd / systemd / 计划任务）\n' +
    '  clawdao daemon status      看注册状态与单元内容\n' +
    '  clawdao daemon uninstall   撤销',
};

function printHelp(): void {
  const lines = [
    'clawdao — 本地 AI 数字员工运行时',
    '',
    '用法：',
    '  clawdao <noun> [verb] [options]',
    '',
    '命令：',
    '  onboard                首次安装引导：初始化 ~/.clawdao、检测依赖、生成配置',
    '  gateway start|stop|restart|status|logs',
    '                         网关生命周期（start 会托管前端并打开浏览器）',
    '  desktop                拉起 Tauri 壳（可选形态：托盘/浮窗/快捷键/Updater/深链）',
    '  daemon install|status|uninstall',
    '                         开机自启（npm/CLI 形态；桌面端用设置里的自动启动）',
    '  doctor [--json]        体检：Node/Bun/Docker/沙箱镜像/端口/配置/迁移/gateway',
    '  config get|set|list|path   ~/.clawdao/config.json',
    '  sandbox status|image rebuild|exec   容器沙箱',
    '  employee list|show     数字员工',
    '  agent -m "<msg>"       驱动一个员工/CEO 会话（完整能力，含审批与提问交互）',
    '  session list|show|rm   会话',
    '  mcp list|add|remove|tools|call   MCP server 与工具',
    '  skill list|show        技能',
    '  project list|run|stop  项目',
    '  version [--json]       版本号',
    '',
    '典型流程：',
    '  clawdao gateway start     # 起 gateway，托管前端，打开浏览器',
    '  clawdao desktop           # 可选：拉起 Tauri 壳',
    '',
    'agent 的常用参数：',
    '  -m, --message <text>      本轮输入（也可直接写位置参数）',
    '  --employee <id>           目标员工（缺省 = CEO）',
    '  --cwd <dir>               工具作用域目录',
    '  --model <provider/model>  模型钉住',
    '  --capability <id>         启用能力（可重复）',
    '  --skill <id>              本轮技能（可重复）',
    '  --thinking <level>        思考档位',
    '  --allow-browser / --no-browser',
    '  --yes                     免审批',
    '  --behavior steer|followUp',
    '  --attach <path>           附件（可重复）',
    '  --continue                续用会话历史',
    '',
    `版本 ${VERSION}`,
  ];
  console.log(lines.join('\n'));
}

/**
 * CLI 主入口（导出以便测试直接调用 —— 不用 spawn 进程）。
 *
 * @param argv 完整参数（含 `node` 与脚本名这两位）。
 * @returns 进程退出码。
 */
export async function main(argv: string[]): Promise<number> {
  const args = argv.slice(2);
  const noun = args[0];

  if (!noun || noun === '--help' || noun === '-h' || noun === 'help') {
    printHelp();
    return 0;
  }

  const p = parseArgs(args.slice(1));
  const verb = p.positional[0];

  // ⭐ 子命令级 `--help` / `-h`：**打印帮助而不是执行命令**。
  //
  //   之前只有 `clawdao --help`（help 在**第一个**参数位置）才被识别 ⇒
  //   `clawdao desktop --help` 会**真的去拉起桌面端**（实测：应用被启动了）。
  //   ⭐ 这类「看起来是查帮助、实际干了事」的命令最容易被误用。
  //
  // ⭐ 这一段**必须在 `version` 分支之前** ⇒ 否则 `clawdao version --help`
  //   会打印版本号（而不是帮助）⇒ 行为不一致。
  if (p.flags.has('help') || p.flags.has('h')) {
    printHelp();
    const usage = NOUN_USAGE[noun];
    if (usage) {
      console.error('');
      console.error(`「${noun}」用法：`);
      console.error(usage);
    }
    return 0;
  }

  if (noun === 'version' || noun === '--version' || noun === '-v') {
    if (p.flags.has('json')) {
      console.log(JSON.stringify({ name: '@clawdao/clawdao', version: VERSION }));
    } else {
      console.log(VERSION);
    }
    return 0;
  }

  switch (noun) {
    case 'onboard':
      return onboard({
        json: bool(p, 'json') === true,
        installDaemon: bool(p, 'install-daemon') === true,
      });

    case 'gateway': {
      const startOpts = {
        port: one(p, 'port') ? Number(one(p, 'port')) : undefined,
        host: one(p, 'host'),
        noOpen: bool(p, 'no-open') === true,
        daemon: bool(p, 'daemon') === true,
        verbose: bool(p, 'verbose') === true,
      };
      switch (verb) {
        case 'start':
          return gatewayStart(startOpts);
        case 'stop':
          return gatewayStop();
        case 'restart':
          return gatewayRestart(startOpts);
        case 'status':
          return gatewayStatus();
        case 'logs':
          return gatewayLogs(Number(one(p, 'lines') ?? 100));
        default:
          console.error('用法：clawdao gateway <start|stop|restart|status|logs>');
          return 64;
      }
    }

    case 'desktop':
      return desktopRun({ verbose: bool(p, 'verbose') === true });

    // ── 开机自启（npm / CLI 形态）────────────────────────────────────────
    //   ⭐ 桌面端那套是 `tauri-plugin-autostart`（拉起 Tauri 壳）；
    //     这里管的是**没有壳**的 gateway 形态 ⇒ 两者标签不同、互不覆盖。
    case 'daemon': {
      const opts = {
        port: one(p, 'port') ? Number(one(p, 'port')) : undefined,
        host: one(p, 'host'),
      };
      switch (verb) {
        case 'install':
          return runDaemonCommand(installDaemon(opts));
        case 'uninstall':
          return runDaemonCommand(uninstallDaemon(opts));
        case 'status':
          return runDaemonCommand(daemonStatus(opts));
        default:
          console.error('用法：clawdao daemon <install|status|uninstall>');
          return 64;
      }
    }

    case 'doctor':
      return doctor({ json: bool(p, 'json') === true });

    case 'config':
      return configCommand(verb, p.positional.slice(1), { json: bool(p, 'json') === true });

    case 'session':
      return sessionCommand(verb, p.positional.slice(1));

    case 'mcp':
      return mcpCommand(verb, p.positional.slice(1), p.flags);

    case 'skill':
      return skillCommand(verb, p.positional.slice(1));

    case 'project':
      return projectCommand(verb, p.positional.slice(1));

    case 'employee':
      return employeeCommand(verb, p.positional.slice(1));

    case 'sandbox':
      return sandboxCommand(verb, p.positional.slice(1));

    case 'agent': {
      const message = one(p, 'message', 'm') ?? p.positional[0];
      if (!message) {
        console.error('用法：clawdao agent -m "<msg>"');
        return 64;
      }
      const opts: AgentOptions = {
        prompt: message,
        employee: one(p, 'employee'),
        systemPrompt: one(p, 'system-prompt'),
        systemPromptFile: one(p, 'system-prompt-file'),
        cwd: one(p, 'cwd'),
        model: one(p, 'model'),
        modelApi: one(p, 'model-api'),
        modelBaseUrl: one(p, 'model-base-url'),
        capability: many(p, 'capability'),
        skill: many(p, 'skill'),
        thinking: one(p, 'thinking'),
        allowBrowser: bool(p, 'allow-browser', 'no-browser'),
        yes: bool(p, 'yes') === true,
        behavior: one(p, 'behavior') as 'steer' | 'followUp' | undefined,
        attach: many(p, 'attach'),
        continueSession: bool(p, 'continue') === true,
        session: one(p, 'session'),
        baseUrl: one(p, 'gateway-url'),
      };
      return agentRun(opts);
    }

    default:
      console.error(`❌ 未知命令：${noun}`);
      console.error('   试试：clawdao --help');
      return 64;
  }
}

/**
 * ⭐ 只在「本模块就是入口」时自动执行。
 *
 *   之前是无条件 `const code = await main(process.argv); process.exit(code);`
 *   ⇒ **被 import 时也会跑 CLI** ⇒ 单测 `import { main }` 会直接执行命令
 *   并 `process.exit` ⇒ 测试进程在跑第一条用例前就结束了（实测：
 *   测试文件只打印出帮助文本、没有用例结果）。
 */
function isCliEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const { realpathSync } = require('node:fs') as typeof import('node:fs');
    const { pathToFileURL } = require('node:url') as typeof import('node:url');
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isCliEntry()) {
  const code = await main(process.argv);
  process.exit(code);
}
