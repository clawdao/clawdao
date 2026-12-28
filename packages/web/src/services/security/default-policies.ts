/**
 * v1.0.26 — 默认安全策略（plan 32 §4.3 / §7.1 / §8.1 / Stage B B-4）。
 *
 * 与 plan 的两处偏差说明：
 *   1. plan 的 review 规则里有 `rm -rf node_modules → allow` 例外，但
 *      引擎按「最严格优先」裁决（§12 风险表），该例外永远被
 *      `rm -rf → prompt` 覆盖，属于死规则 —— 移除。
 *   2. plan 的 restricted 文件策略 `forbiddenPaths: ['**']` 会让
 *      allowedPaths 全部失效（forbidden 先判）。改为只列具体系统目录，
 *      未匹配路径由「默认拒绝」兜底 —— 语义不变、规则不打架。
 *
 * @module services/security/default-policies
 */

import type { FilePolicyConfig, SecurityMode, SecurityRule } from '@clawdao/shared-types';

function rule(
  id: string,
  target: SecurityRule['target'],
  pattern: string,
  decision: SecurityRule['decision'],
  justification: string,
  method?: string,
): SecurityRule {
  return { id, target, pattern, decision, justification, enabled: true, method };
}

const REVIEW_RULES: SecurityRule[] = [
  // ── 危险命令（prompt） ──
  rule('rm-rf', 'command', 'rm -rf', 'prompt', 'rm -rf 可批量删除文件'),
  rule('sudo', 'command', 'sudo *', 'prompt', 'sudo 提权操作'),
  rule('dd', 'command', 'dd *', 'prompt', 'dd 可直接写入块设备'),
  rule('mkfs', 'command', 'mkfs*', 'prompt', 'mkfs 格式化文件系统'),
  rule('chmod-777', 'command', 'chmod 777', 'prompt', 'chmod 777 不安全'),
  rule('chown', 'command', 'chown *', 'prompt', 'chown 改变文件所有者'),
  rule('git-push-force', 'command', 'git push * --force', 'prompt', '强制推送可能丢失提交'),
  rule('git-push-force-short', 'command', 'git push * -f', 'prompt', '强制推送可能丢失提交'),

  // ── 敏感文件写入 ──
  rule('write-ssh', 'file_write', '**/.ssh/**', 'forbidden', '禁止修改 SSH 配置'),
  rule('write-etc', 'file_write', '/etc/**', 'forbidden', '禁止修改系统配置'),
  rule('write-dotenv', 'file_write', '**/.env*', 'prompt', '环境变量文件可能包含密钥'),

  // ── 网络操作 ──
  rule('net-loopback', 'network', 'http://127.0.0.1:**', 'prompt', '访问本地服务'),
  rule('net-localhost', 'network', 'http://localhost:**', 'prompt', '访问本地服务'),
  rule('net-10', 'network', 'http://10.**', 'prompt', '访问内网'),
  rule('net-192', 'network', 'http://192.168.**', 'prompt', '访问内网'),
  rule('net-post', 'network', '', 'prompt', 'POST 请求外发数据', 'POST'),
  rule('net-put', 'network', '', 'prompt', 'PUT 请求外发数据', 'PUT'),
  rule('net-delete', 'network', '', 'prompt', 'DELETE 请求删除远程资源', 'DELETE'),
];

const RESTRICTED_EXTRA: SecurityRule[] = [
  rule('rm-rf-forbid', 'command', 'rm -rf /', 'forbidden', '禁止删除根目录'),
  rule('sudo-forbid', 'command', 'sudo *', 'forbidden', '禁止提权操作'),
  rule('dd-forbid', 'command', 'dd *', 'forbidden', '禁止直接写入设备'),
  rule('mkfs-forbid', 'command', 'mkfs*', 'forbidden', '禁止格式化设备'),
  rule('net-http-forbid', 'network', 'http://**', 'forbidden', '受限模式只允许 HTTPS'),
];

/** 三档命令/网络策略（plan 32 §4.3）。 */
export const DEFAULT_POLICIES: Record<SecurityMode, SecurityRule[]> = {
  trusted: [],
  review: REVIEW_RULES,
  restricted: [...REVIEW_RULES, ...RESTRICTED_EXTRA],
};

/** 三档文件写入策略（plan 32 §7.1，偏差见模块注释）。 */
export const DEFAULT_FILE_POLICY: Record<SecurityMode, FilePolicyConfig> = {
  trusted: {
    allowedPaths: ['**'],
    forbiddenPaths: [],
    needsApproval: [],
  },
  review: {
    allowedPaths: [
      '**/workspace/**',
      '~/Documents/**',
      '~/Movies/clawdao/**',
      '~/Desktop/**',
      '~/.clawdao/**',
    ],
    forbiddenPaths: [
      '**/.ssh/**',
      '/etc/**',
      '/usr/**',
      '/bin/**',
      '/boot/**',
      '/dev/**',
      '/sys/**',
      '/proc/**',
      '**/.git/**',
    ],
    needsApproval: ['**/*.env*', '**/*key*', '**/*secret*', '**/*token*', '/tmp/**'],
  },
  restricted: {
    allowedPaths: ['**/workspace/**', '~/.clawdao/**'],
    forbiddenPaths: [
      '**/.ssh/**',
      '/etc/**',
      '/usr/**',
      '/bin/**',
      '/boot/**',
      '/dev/**',
      '/sys/**',
      '/proc/**',
    ],
    needsApproval: [],
  },
};
