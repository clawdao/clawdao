import { describe, expect, test } from 'bun:test';

import {
  clearIssueToolContext,
  createIssueToolsExtension,
  setIssueToolContext,
} from '../extensions/issue-tools';

function makeApi() {
  const tools = new Map<string, any>();
  return {
    tools,
    api: { registerTool: (tool: any) => tools.set(tool.name, tool) } as any,
  };
}

describe('issue-tools extension', () => {
  test('registers 5 tools', () => {
    const { api, tools } = makeApi();
    createIssueToolsExtension('s1')(api);
    expect([ ...tools.keys() ].sort()).toEqual([
      'issue_ask', 'issue_comment', 'issue_progress', 'issue_request_close', 'issue_triage',
    ]);
  });

  test('progress/comment/ask/requestClose call the lease client', async () => {
    const calls: any[] = [];
    const client = {
      progress: async (...args: any[]) => { calls.push([ 'progress', ...args ]); },
      comment: async (...args: any[]) => { calls.push([ 'comment', ...args ]); },
      ask: async (...args: any[]) => { calls.push([ 'ask', ...args ]); },
      triage: async (...args: any[]) => { calls.push([ 'triage', ...args ]); },
      requestClose: async (...args: any[]) => { calls.push([ 'close', ...args ]); },
    };
    setIssueToolContext('s1', { client: client as any, publicNo: 'CL-1', leaseToken: 'l1' });
    const { api, tools } = makeApi();
    createIssueToolsExtension('s1')(api);

    await tools.get('issue_progress').execute('t1', { percent: 40, phase: 'fix', summary: 'ok' });
    await tools.get('issue_comment').execute('t2', { bodyMd: 'hi', visibility: 'public' });
    await tools.get('issue_ask').execute('t3', { questions: [ { key: 'steps', label: '复现步骤？' } ] });
    await tools.get('issue_triage').execute('t3b', { priority: 1, labels: ['crash'], questions: [ { key: 'steps', label: '复现步骤？' } ] });
    await tools.get('issue_request_close').execute('t4', { summary: 'fixed', resolvedVersion: '1.0.34' });

    expect(calls.map(c => c[0])).toEqual([ 'progress', 'comment', 'ask', 'triage', 'close' ]);
    expect(calls[0][3].percent).toBe(40);
    expect(calls[1][3]).toBe('hi');
    expect(calls[2][3][0].key).toBe('steps');
    expect(calls[3][3].priority).toBe(1);
    expect(calls[4][3].resolvedVersion).toBe('1.0.34');

    clearIssueToolContext('s1');
    const result = await tools.get('issue_progress').execute('t5', { percent: 1, phase: 'x', summary: 'x' });
    expect(result.details.error).toBe(true);
  });

  test('session contexts are isolated', async () => {
    const a: any[] = [];
    const b: any[] = [];
    setIssueToolContext('a', { client: { progress: async () => { a.push(1); }, comment: async () => {}, ask: async () => {}, requestClose: async () => {}, triage: async () => {} } as any, publicNo: 'CL-A', leaseToken: 'la' });
    setIssueToolContext('b', { client: { progress: async () => { b.push(1); }, comment: async () => {}, ask: async () => {}, requestClose: async () => {}, triage: async () => {} } as any, publicNo: 'CL-B', leaseToken: 'lb' });
    const apiA = makeApi();
    const apiB = makeApi();
    createIssueToolsExtension('a')(apiA.api);
    createIssueToolsExtension('b')(apiB.api);
    await apiA.tools.get('issue_progress').execute('t', { percent: 1, phase: 'x', summary: 'x' });
    expect(a.length).toBe(1);
    expect(b.length).toBe(0);
    clearIssueToolContext('a');
    clearIssueToolContext('b');
  });
});
