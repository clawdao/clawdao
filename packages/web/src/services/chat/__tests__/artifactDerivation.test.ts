/**
 * artifactDerivation.test.ts — 「这一轮产出了哪些文件」的派生规则。
 *
 * 这是产物链路**生产者**的回归锁：Plan 054 §4.3 只 ship 了消费端
 * （bus 事件的 artifactPaths/messageId 全仓无生产者），消息里的产物
 * 缩略图从未渲染过。现在改为从 `msg.toolCalls` 派生（实时 SSE 与
 * JSONL 水合都会填），规则由本文件钉住。
 */
import { describe, it, expect } from 'vitest';
import {
  artifactKindFromPath,
  deriveArtifactsFromToolCalls,
} from '../artifactDerivation';
import type { ToolCallEntry } from '../types';

function call(partial: Partial<ToolCallEntry> & { name: string; args?: unknown }): ToolCallEntry {
  return {
    id: partial.id ?? 'tc-1',
    name: partial.name,
    args: partial.args,
    startedAt: '2026-09-16T00:00:00.000Z',
    status: partial.status ?? 'done',
  };
}

describe('deriveArtifactsFromToolCalls', () => {
  it('write 的 file_path 派生成产物；kind 按扩展名', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'write', args: { file_path: '/app/docs/spec.md', content: 'x' } }),
    ]);
    expect(refs).toEqual([{ artifactId: '/app/docs/spec.md', kind: 'markdown' }]);
  });

  it('edit 也算产出（同一条消息 write 后再 edit 只留一次）', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'write', args: { file_path: '/app/a.png' } }),
      call({ name: 'edit', id: 'tc-2', args: { file_path: '/app/a.png' } }),
    ]);
    expect(refs).toHaveLength(1);
    expect(refs[0].kind).toBe('image');
  });

  it('read / grep 等非产出工具不产出', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'read', args: { file_path: '/app/x.md' } }),
      call({ name: 'grep', args: { pattern: 'x' } }),
    ]);
    expect(refs).toEqual([]);
  });

  it('running / error 的调用不产出（文件可能还没落盘 / 已经失败）', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'write', id: 'a', args: { file_path: '/app/running.md' }, status: 'running' }),
      call({ name: 'write', id: 'b', args: { file_path: '/app/failed.md' }, status: 'error' }),
      call({ name: 'write', id: 'c', args: { file_path: '/app/ok.md' } }),
    ]);
    expect(refs.map((r) => r.artifactId)).toEqual(['/app/ok.md']);
  });

  it('args 缺失 / 字段名异常 / 空白路径都安全跳过', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'write' }),
      call({ name: 'write', id: 'b', args: 'not-an-object' }),
      call({ name: 'write', id: 'c', args: { file_path: '   ' } }),
      call({ name: 'write', id: 'd', args: { filePath: '/app/camel.md' } }),
    ]);
    expect(refs.map((r) => r.artifactId)).toEqual(['/app/camel.md']);
  });

  it('undefined / 空数组 → []', () => {
    expect(deriveArtifactsFromToolCalls(undefined)).toEqual([]);
    expect(deriveArtifactsFromToolCalls([])).toEqual([]);
  });
});

describe('artifactKindFromPath', () => {
  it('按扩展名映射到 7 种 kind，未知回落到 file', () => {
    expect(artifactKindFromPath('/a/x.PNG')).toBe('image');
    expect(artifactKindFromPath('/a/x.svg')).toBe('svg');
    expect(artifactKindFromPath('/a/x.mp3')).toBe('audio');
    expect(artifactKindFromPath('/a/x.mp4')).toBe('video');
    expect(artifactKindFromPath('/a/x.html')).toBe('html');
    expect(artifactKindFromPath('/a/x.markdown')).toBe('file');
    expect(artifactKindFromPath('/a/x.ts')).toBe('code');
    expect(artifactKindFromPath('/a/x.zip')).toBe('file');
  });
});

describe('bash 重定向派生（窄规则）', () => {
  it('cat > file <<EOF：剥掉 heredoc 正文，只认重定向目标', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({
        name: 'bash',
        args: { command: "cat > /app/docs/report.md <<'EOF'\n正文里有 a > b 这种行\nEOF" },
      }),
    ]);
    expect(refs.map((r) => r.artifactId)).toEqual(['/app/docs/report.md']);
  });

  it('>> 追加 / tee / tee -a 都认；同命令多目标按顺序', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'bash', id: 'a', args: { command: 'echo hi >> /app/a.log' } }),
      call({ name: 'bash', id: 'b', args: { command: 'echo x | tee /app/b.txt | tee -a /app/c.txt' } }),
    ]);
    expect(refs.map((r) => r.artifactId)).toEqual(['/app/a.log', '/app/b.txt', '/app/c.txt']);
  });

  it('stderr 重定向 / fd 复制 / /dev/null 不算产出', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'bash', args: { command: 'npm run build 2>/dev/null >&1 > /dev/null' } }),
    ]);
    expect(refs).toEqual([]);
  });

  it('没有重定向的 bash（ls/grep/git）不产出', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'bash', args: { command: 'ls -la /app && git status' } }),
    ]);
    expect(refs).toEqual([]);
  });

  it('引号路径正常取；变量拼接解析不出就不产出', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'bash', id: 'a', args: { command: 'echo x > "/app/带空格 的文件.md"' } }),
      call({ name: 'bash', id: 'b', args: { command: 'echo x > $OUT/result.md' } }),
    ]);
    expect(refs.map((r) => r.artifactId)).toEqual(['/app/带空格 的文件.md']);
  });

  it('bash 与 write 混用：同路径去重', () => {
    const refs = deriveArtifactsFromToolCalls([
      call({ name: 'write', id: 'a', args: { path: '/app/x.md' } }),
      call({ name: 'bash', id: 'b', args: { command: 'cat >> /app/x.md <<EOF\nmore\nEOF' } }),
    ]);
    expect(refs).toHaveLength(1);
  });
});
