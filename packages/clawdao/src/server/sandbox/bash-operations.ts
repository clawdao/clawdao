/**
 * 沙箱版 `BashOperations` —— plan 076 W2.3（Pi 的 bash 工具接容器）。
 *
 * ## 为什么是**同名覆盖**而不是改 Pi
 *
 * Pi 的 `customTools` 按**名字**覆盖内置工具 ⇒ 工具名仍是 `bash`，
 * 能力面板 / 工具集徽标 / 模型认知**全都不变**，
 * 只有「这条命令实际在哪执行」变了。
 * ⇒ 这也是 fix-12（给 shell 补默认超时）用的同一套机制 ⇒ 两处可以叠加。
 *
 * ## 三条语义
 *
 * 1. ⭐ **只挂当前项目目录**（`buildDockerExecArgv` 里的 `-v cwd:cwd:rw`）
 *    ⇒ 容器里**看不见**宿主的 `~/.ssh`、其它项目、浏览器 profile。
 * 2. ⭐ **切项目不新建容器**（plan W2.2）：`--workdir` + `-v` 换挂载即可。
 * 3. ⭐ **沙箱关掉时用 Pi 原本的本地执行**（`createLocalBashOperations`）
 *    ⇒ 沙箱是**加固**，不是**功能开关** —— 关掉它功能不变，只是少了隔离。
 *
 * ## ⚠️ 命令字符串 vs argv
 *
 * Pi 传给 `exec` 的是**一整条 shell 命令字符串**（模型写的）⇒ 容器里
 * 用 `bash -lc <command>` 执行。这与 Pi 本地执行器的语义一致
 * （本地也是 `bash -c`）⇒ 行为可比。
 */

import { spawn } from 'child_process';
import type { BashOperations } from '@earendil-works/pi-coding-agent';
import { createLocalBashOperations } from '@earendil-works/pi-coding-agent';

import { buildDockerExecArgv, readSandboxConfig, type SandboxConfig } from './config';
import { ensureSandboxContainer } from './index';

/**
 * 造一个「在沙箱容器里跑」的 `BashOperations`。
 *
 * @param cfg 沙箱配置（缺省读环境变量）
 */
export function createSandboxBashOperations(
  cfg: SandboxConfig = readSandboxConfig(),
): BashOperations {
  // ⭐ 沙箱关掉 ⇒ 用 Pi 原本的本地执行器（功能不变，只是没有隔离）。
  if (cfg.mode !== 'docker') {
    return createLocalBashOperations();
  }

  return {
    exec: (command, cwd, options) =>
      new Promise((resolve, reject) => {
        const ensured = ensureSandboxContainer(cfg);
        if (!ensured.ok) {
          // ⭐ **不静默降级**：沙箱模式是 docker 而沙箱不可用 ⇒ 直接报错。
          reject(new Error(ensured.error));
          return;
        }

        const argv = buildDockerExecArgv(
          {
            command: ['bash', '-lc', command],
            cwd,
            // ⭐ v1.0.35 —— 用**类型谓词**窄化（`filter` 不会自动窄化 value
            //   ⇒ 旧写法出来的是 `{[k:string]: string|undefined}` ⇒ 类型对不上
            //   `Record<string,string>`；而且 undefined 值会被带进容器 env）。
            env: options.env
              ? Object.fromEntries(
                  Object.entries(options.env).filter(
                    (entry): entry is [string, string] => typeof entry[1] === 'string',
                  ),
                )
              : undefined,
          },
          cfg,
        );

        const child = spawn('docker', argv, { stdio: ['ignore', 'pipe', 'pipe'] });

        let timedOut = false;
        let settled = false;
        let timer: NodeJS.Timeout | undefined;

        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          fn();
        };

        if (options.timeout !== undefined) {
          timer = setTimeout(() => {
            timedOut = true;
            try {
              child.kill('SIGKILL');
            } catch {
              /* 已退出 */
            }
          }, options.timeout * 1000);
        }

        const onAbort = () => {
          try {
            child.kill('SIGKILL');
          } catch {
            /* 已退出 */
          }
        };
        if (options.signal) {
          if (options.signal.aborted) onAbort();
          else options.signal.addEventListener('abort', onAbort, { once: true });
        }

        child.stdout?.on('data', (d: Buffer) => options.onData(d));
        child.stderr?.on('data', (d: Buffer) => options.onData(d));

        child.on('error', (err) => {
          finish(() => reject(new Error(`沙箱执行失败：${err.message}`)));
        });

        child.on('exit', (code, signal) => {
          finish(() => {
            if (options.signal?.aborted) {
              reject(new Error('aborted'));
              return;
            }
            if (timedOut) {
              reject(new Error(`timeout:${options.timeout}`));
              return;
            }
            // 被信号杀掉 ⇒ 用 shell 惯例的 128+signal（与 Pi 的本地执行器一致）。
            resolve({ exitCode: code ?? (signal ? 128 : 1) });
          });
        });
      }),
  };
}
