/**
 * ⭐ 2026-12-11 —— 按项目名找本机仓库（只建议，不自动绑定）。
 *
 * 绑错仓库 = 在错误的代码库里真跑一遍 ⇒ 命中多个时**一个都不给**。
 */
import { describe, expect, it } from 'vitest';

import { matchProjectByName, type MatchableProject } from '../projectMatch';

const PROJECTS: MatchableProject[] = [
  { id: 'p1', name: 'clawdao', path: '/code/clawdao' },
  { id: 'p2', name: 'lims-web', path: '/code/lims-web' },
];

describe('matchProjectByName', () => {
  it('⭐ 标题里出现唯一项目名 ⇒ 命中它', () => {
    expect(matchProjectByName('CL-3 lims-web 登录页报错', PROJECTS)).toEqual(PROJECTS[1]);
  });

  it('大小写 / 全角差异也能命中（NFKC + lower）', () => {
    expect(matchProjectByName('LIMS-WEB 报错', PROJECTS)).toEqual(PROJECTS[1]);
  });

  it('⚠️ 命中多个 ⇒ 不猜（null）', () => {
    expect(matchProjectByName('clawdao 里的 lims-web 报错', PROJECTS)).toBeNull();
  });

  it('一个都没命中 ⇒ null', () => {
    expect(matchProjectByName('某个别的产品', PROJECTS)).toBeNull();
  });

  it('⚠️ 名字只有 1 个字符的项目不参与匹配（误命中率极高）', () => {
    expect(matchProjectByName('a 项目坏了', [{ id: 'p', name: 'a', path: '/x' }])).toBeNull();
  });

  it('空文本 / 空清单 ⇒ null', () => {
    expect(matchProjectByName('', PROJECTS)).toBeNull();
    expect(matchProjectByName('clawdao', [])).toBeNull();
  });
});
