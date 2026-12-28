/**
 * skillImport.ts — 把市场里的「技能」资产落进 `~/.clawdao/skills/<id>/SKILL.md`
 *
 * v1.0.32 / plan 069 · D-7（权限强制确认）
 *
 * ## 技能是什么形态
 *
 * 实测契约（`src-tauri/src/commands/skills.rs`）：
 * · 目录布局 `<dir>/<id>/SKILL.md`（Pi SDK 扫描的就是这个）
 * · `validate_skill_id`：**只允许 `[a-z0-9_-]`，长度 1..=64，不能以 `.`/`-` 开头**
 * · 文件内容 = YAML frontmatter + markdown body，渲染层负责解析 frontmatter
 *
 * ⚠️ 市场资产的名字是中文（「网页抓取与正文提取」），**直接当 id 会被 Rust 拒**。
 * 所以这里必须 slugify —— 而且 slugify 之后仍要再过一次 id 规则，
 * 因为「只含中文」的名字 slugify 后可能变成空串。
 *
 * ## D-7：权限必须显式同意
 *
 * 技能**会被模型执行**（scripts/ 下的脚本），这不是提示信息而是安全边界。
 * 所以本文件只负责**解析 + 组装 + 校验**，绝不在这里自动安装 ——
 * 安装必须由 UI 在用户勾选权限之后触发（见 `SkillPermissionDialog`）。
 */

import type { MarketplaceSnapshot } from './marketplaceTransfer';

/** 权限项 —— 与 D-7 弹窗里逐项勾选的清单一一对应 */
export type SkillPermission =
  | 'network' // 联网
  | 'exec' // 执行脚本
  | 'read' // 读工作区
  | 'write'; // 写入/删除文件

export const PERMISSION_LABELS: Record<SkillPermission, { label: string; risk: 'high' | 'normal' }> = {
  network: { label: '联网访问', risk: 'high' },
  exec: { label: '执行脚本', risk: 'high' },
  read: { label: '读取工作区文件', risk: 'normal' },
  write: { label: '写入 / 删除文件', risk: 'high' },
};

export interface SkillFile {
  /** 相对 `<id>/` 的路径，如 `SKILL.md`、`scripts/fetch.py` */
  path: string;
  content: string;
}

export interface SkillAsset {
  id: string;
  name: string;
  description: string;
  trigger: string;
  permissions: SkillPermission[];
  files: SkillFile[];
}

export type SkillParseResult =
  | { ok: true; asset: SkillAsset; problems: string[] }
  | { ok: false; problems: string[] };

/**
 * id slugify —— 对齐 Rust 侧 `validate_skill_id` 的规则。
 *
 * 策略：非 `[a-z0-9_-]` 的字符一律换成 `-`，合并连续 `-`，
 * 去掉首尾 `-`；结果为空时回退到一个带随机后缀的占位 id，
 * **绝不返回空串**（空 id 会被 Rust 拒，用户看到的是一句看不懂的错）。
 */
export function slugifySkillId(raw: string, fallbackSeed = 'skill'): string {
  const base = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  const id = base.slice(0, 64);
  if (id) return id;
  // 全是中文等非 ASCII → 退化成稳定占位
  return `${fallbackSeed}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 二次校验：slugify 之后仍可能踩 Rust 的边界（如以 - 开头） */
export function validateSkillId(id: string): string[] {
  const problems: string[] = [];
  if (!id) problems.push('id 为空');
  else if (id.length > 64) problems.push(`id 超长（${id.length} > 64）`);
  else if (!/^[a-z0-9_-]+$/.test(id)) problems.push(`id 含非法字符：${id}`);
  else if (id.startsWith('.') || id.startsWith('-')) problems.push(`id 不能以 . 或 - 开头：${id}`);
  return problems;
}

function isPermission(v: unknown): v is SkillPermission {
  return (
    v === 'network' || v === 'exec' || v === 'read' || v === 'write'
  );
}

/** 从市场 snapshot 解析出技能资产；形状不对就逐条说清 */
export function parseSkillSnapshot(snapshot: MarketplaceSnapshot): SkillParseResult {
  if (snapshot.assetType !== 'skill') {
    return { ok: false, problems: [`这是个「${snapshot.assetType}」资产，不是技能`] };
  }
  const payload = snapshot.payload as {
    name?: string;
    description?: string;
    trigger?: string;
    permissions?: unknown;
    files?: unknown;
    content?: string;
    id?: string;
  } | null;

  if (!payload || typeof payload !== 'object') {
    return { ok: false, problems: ['正文不是对象'] };
  }

  const problems: string[] = [];

  // 文件清单：要么给 files[]，要么给单段 content（我们包成 SKILL.md）
  const files: SkillFile[] = [];
  if (Array.isArray(payload.files) && payload.files.length > 0) {
    for (const f of payload.files as any[]) {
      if (!f || typeof f.path !== 'string' || typeof f.content !== 'string') {
        problems.push('files 里有一项缺 path 或 content');
        continue;
      }
      // ⭐ 路径逃逸防护：技能文件会被写到磁盘上，
      //    一个 `../../.ssh/authorized_keys` 的 path 就是任意写。
      const norm = f.path.replace(/\\/g, '/');
      if (norm.startsWith('/') || norm.split('/').some((seg) => seg === '..')) {
        problems.push(`文件路径不合法（可能是目录逃逸）：${f.path}`);
        continue;
      }
      files.push({ path: norm, content: f.content });
    }
  } else if (typeof payload.content === 'string' && payload.content.trim()) {
    files.push({ path: 'SKILL.md', content: payload.content });
  } else {
    problems.push('既没有 files 清单，也没有 content 正文');
  }

  if (!files.some((f) => f.path === 'SKILL.md')) {
    problems.push('缺少 SKILL.md（Pi SDK 扫描的就是它）');
  }

  const permissions: SkillPermission[] = [];
  const rawPerms = Array.isArray(payload.permissions) ? payload.permissions : [];
  for (const p of rawPerms) {
    if (isPermission(p)) permissions.push(p);
    else problems.push(`不认识的权限「${String(p)}」`);
  }

  const id = slugifySkillId(payload.id || payload.name || snapshot.name || '');
  problems.push(...validateSkillId(id));

  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    problems: [],
    asset: {
      id,
      name: payload.name || snapshot.name || id,
      description: payload.description || '',
      trigger: payload.trigger || '',
      permissions,
      files,
    },
  };
}

/**
 * 组装要写入 `<id>/SKILL.md` 的内容。
 *
 * 若资产自带 SKILL.md 就**原样用它**（发布方写的说明比我们在外面拼的更准）；
 * 只有在资产没给正文时才用 frontmatter + trigger 兜底拼一份。
 */
export function buildSkillMarkdown(asset: SkillAsset): string {
  const own = asset.files.find((f) => f.path === 'SKILL.md');
  // ⚠️ 必须判空：发布方给了 `content: ''` 时直接返回它，
  //   装出来的就是一个**空技能** —— 用户点开才发现「这技能什么都不会」。
  if (own && own.content.trim()) return own.content;

  const fm = [
    '---',
    `name: ${asset.id}`,
    `description: ${asset.description || asset.name}`,
    '---',
  ].join('\n');
  const body = asset.trigger || asset.description || asset.name;
  return `${fm}\n\n${body}\n`;
}

/** 组装将要落盘的完整文件清单（SKILL.md 放第一个） */
export function buildSkillFiles(asset: SkillAsset): SkillFile[] {
  const others = asset.files.filter((f) => f.path !== 'SKILL.md');
  return [{ path: 'SKILL.md', content: buildSkillMarkdown(asset) }, ...others];
}
