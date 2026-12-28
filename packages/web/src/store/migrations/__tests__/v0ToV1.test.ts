import { describe, it, expect } from 'vitest';
import { migrateSessionsToV1, needsMigration } from '../v0ToV1';
import type { Session } from '../../sessionSlice';

describe('migrateSessionsToV1', () => {
  it('migrates a basic employee session', () => {
    const sessions: Session[] = [{
      id: 'session-1', title: 'Test', characterId: 'char-1', agentIds: ['agent-1'],
      messages: [
        { id: 'm1', role: 'user', content: 'Hello', createdAt: '2026-01-01T00:00:00Z' } as any,
        { id: 'm2', role: 'assistant', content: 'Hi there', createdAt: '2026-01-01T00:00:01Z' } as any,
      ],
      avatarType: 'real' as const, avatarModelUrl: null, knowledgeBaseIds: [],
      lastRetrievedChunks: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z',
    } as Session];

    const result = migrateSessionsToV1(sessions);
    expect(result.schemaVersion).toBe(1);
    expect(result.migratedCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(result.errors).toHaveLength(0);
    expect(result.chatSessions).toHaveLength(1);
    expect(result.chatSessions[0].sessionKey).toBe('clawdao:employee:char-1');
    expect(result.chatSessions[0].messages).toHaveLength(2);
    // dev 的 ChatSession 类型不含 per-session schemaVersion（版本号在
    // slice 状态与 V0ToV1Result 顶层），断言结果级版本号。
    expect(result.schemaVersion).toBe(1);
  });

  it('uses id fallback when characterId is null', () => {
    const sessions: Session[] = [{
      id: 'session-2', title: 'No Char', characterId: null, agentIds: [],
      messages: [{ id: 'm3', role: 'user', content: 'Test', createdAt: '2026-01-01T00:00:00Z' } as any],
      avatarType: null, avatarModelUrl: null,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z',
    } as Session];
    expect(migrateSessionsToV1(sessions).chatSessions[0].sessionKey).toBe('session-2');
  });

  it('handles legacy toolCall messages', () => {
    const sessions: Session[] = [{
      id: 'session-3', title: 'Tool', characterId: 'char-2', agentIds: [],
      messages: [
        { id: 'm4', role: 'assistant', content: 'Let me check', createdAt: '2026-01-01T00:00:00Z' } as any,
        { id: 'm5', role: 'tool', content: '', createdAt: '2026-01-01T00:00:01Z',
          toolCall: { name: 'get_weather', parameters: '{"city":"Beijing"}', result: 'Sunny', success: true } } as any,
      ],
      avatarType: 'real' as const, avatarModelUrl: null,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z',
    } as Session];
    const result = migrateSessionsToV1(sessions);
    expect(result.migratedCount).toBe(1);
    expect(result.chatSessions[0].messages.some((m) => (m as any).toolCalls)).toBeTruthy();
  });

  it('handles empty sessions array', () => {
    const result = migrateSessionsToV1([]);
    expect(result.migratedCount).toBe(0);
    expect(result.chatSessions).toHaveLength(0);
  });

  it('handles sessions with empty messages', () => {
    const sessions: Session[] = [{
      id: 'session-4', title: 'Empty', characterId: null, agentIds: [], messages: [],
      avatarType: null, avatarModelUrl: null,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:01Z',
    } as Session];
    expect(migrateSessionsToV1(sessions).migratedCount).toBe(1);
  });
});

describe('needsMigration', () => {
  it('returns true for sessions with legacy toolCall', () => {
    const sessions: Session[] = [{
      id: 's1', title: 'Old', characterId: null, agentIds: [],
      messages: [{ id: 'm1', role: 'tool', content: '', toolCall: { name: 'fn' } }] as any,
      avatarType: null, avatarModelUrl: null, createdAt: '', updatedAt: '',
    } as Session];
    expect(needsMigration(sessions)).toBe(true);
  });

  it('returns false for sessions without legacy fields', () => {
    const sessions: Session[] = [{
      id: 's2', title: 'New', characterId: null, agentIds: [],
      messages: [{ id: 'm2', role: 'assistant', content: 'Hi', contentBlocks: [] }] as any,
      avatarType: null, avatarModelUrl: null, createdAt: '', updatedAt: '',
    } as Session];
    expect(needsMigration(sessions)).toBe(false);
  });

  it('returns false for empty sessions array', () => {
    expect(needsMigration([])).toBe(false);
  });
});
