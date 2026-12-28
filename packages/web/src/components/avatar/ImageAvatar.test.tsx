/**
 * ImageAvatar.test.tsx — v1.0.40「图片形象」（2D 照片数字人）行为守卫
 *
 * 锁住三件事：
 *  1. 渲染：有照片 → <img> + 光环；没照片 → 占位（不白屏）；
 *     useAssetUrl 未 resolve 时不能提前说「未设置照片形象」（那是撒谎）。
 *  2. 状态动效：turn.state（LISTENING / SPEAKING / PROCESSING / TRANSCRIBING）
 *     必须落到 `data-avatar-state`（CSS 按它挂动画）；无回合 / 未知值 → IDLE（不动）。
 *  3. 接入面：SpotlightArea 必须有 `case 'image'`，CharacterSettingsModal 的
 *     形象类型下拉必须有「图片形象」+ 选图后写 avatarModelFilePath（复用字段，
 *     不新增库字段）。—— 这两处是纯结构守卫：弹窗/舞台依赖十来个 slice，
 *     jsdom 里 mock 成本高于被测对象（同 characterSettingsTabs.test.ts 的理由）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { TurnState } from '@clawdao/shared-types';

const mockUseAssetUrl = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useAssetUrl', () => ({ useAssetUrl: mockUseAssetUrl }));

import { ImageAvatar } from './ImageAvatar';

const CSS = readFileSync(resolve(__dirname, './image-avatar.css'), 'utf-8');
/** 剥注释后再匹配 —— 否则注释里的字样会让守卫恒绿。 */
const CSS_NO_COMMENTS = CSS.replace(/\/\*[\s\S]*?\*\//g, '');

beforeEach(() => {
  mockUseAssetUrl.mockReset();
  mockUseAssetUrl.mockReturnValue('blob:photo-1');
});

describe('ImageAvatar —— 2D 照片形象渲染', () => {
  it('有照片时渲染 <img> + 光环，并把地址交给 useAssetUrl 解析', () => {
    render(<ImageAvatar imageUrl="/photos/lisa.png" turnState={null} name="Lisa" />);

    const photo = screen.getByTestId('image-avatar-photo') as HTMLImageElement;
    expect(photo.src).toContain('blob:photo-1');
    expect(photo.alt).toBe('Lisa 的形象');
    expect(photo.className).toContain('ia-photo');
    expect(screen.getByTestId('image-avatar-halo')).toBeInTheDocument();
    expect(mockUseAssetUrl).toHaveBeenCalledWith('/photos/lisa.png');
  });

  it('没配照片时给占位（不白屏），且不渲染 <img>', () => {
    mockUseAssetUrl.mockReturnValue(null);
    render(<ImageAvatar imageUrl={null} turnState="SPEAKING" />);

    expect(screen.getByTestId('image-avatar-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('image-avatar-photo')).toBeNull();
  });

  it('有路径但还没解析出 blob 时显示「加载中」——不能说成「未设置」', () => {
    mockUseAssetUrl.mockReturnValue(null);
    render(<ImageAvatar imageUrl="/photos/lisa.png" />);

    expect(screen.getByTestId('image-avatar-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('image-avatar-empty')).toBeNull();
  });
});

describe('ImageAvatar —— 回合状态驱动动效（data-avatar-state）', () => {
  const activeStates: TurnState[] = ['LISTENING', 'SPEAKING', 'PROCESSING', 'TRANSCRIBING'];

  it.each(activeStates)('%s 落到 data-avatar-state，且 CSS 里有对应的动画规则', (state) => {
    render(<ImageAvatar imageUrl="/photos/lisa.png" turnState={state} />);

    const stage = screen.getByTestId('image-avatar');
    expect(stage).toHaveAttribute('data-avatar-state', state);
    // CSS 必须真的给这个状态下挂动画（守卫不许只信 TS 的 data 属性）
    expect(CSS_NO_COMMENTS).toContain(`[data-avatar-state='${state}'] .ia-photo`);
    expect(CSS_NO_COMMENTS).toMatch(
      new RegExp(`\\[data-avatar-state='${state}'\\] \\.ia-photo \\{[^}]*animation:`),
    );
  });

  it('没有回合 / 未知值时是 IDLE（静态，不动）', () => {
    const { rerender } = render(<ImageAvatar imageUrl="/photos/lisa.png" turnState={null} />);
    expect(screen.getByTestId('image-avatar')).toHaveAttribute('data-avatar-state', 'IDLE');

    rerender(<ImageAvatar imageUrl="/photos/lisa.png" turnState={'WAT' as TurnState} />);
    expect(screen.getByTestId('image-avatar')).toHaveAttribute('data-avatar-state', 'IDLE');

    // IDLE 不该挂任何动画（否则「不说话也在动」）
    expect(CSS_NO_COMMENTS).not.toContain("[data-avatar-state='IDLE']");
  });

  it('照片用 contain（完整露出脸），并且有两组以上关键帧', () => {
    expect(CSS_NO_COMMENTS).toMatch(/\.ia-photo\s*\{[^}]*object-fit:\s*contain/);
    expect(CSS_NO_COMMENTS).toContain('@keyframes ia-breathe');
    expect(CSS_NO_COMMENTS).toContain('@keyframes ia-talk');
    expect(CSS_NO_COMMENTS).toContain('@keyframes ia-halo-pulse');
  });
});

describe('接入面结构守卫（舞台 + 员工设置弹窗）', () => {
  const SPOTLIGHT = readFileSync(
    resolve(__dirname, '../../stage/components/spotlight-area.tsx'),
    'utf-8',
  );
  const MODAL = readFileSync(
    resolve(__dirname, '../../stage/components/CharacterSettingsModal.tsx'),
    'utf-8',
  );

  it('SpotlightArea 有 case image → ImageAvatar，并把 turn.state 传下去', () => {
    expect(SPOTLIGHT).toMatch(/case 'image':[\s\S]{0,600}?<ImageAvatar/);
    expect(SPOTLIGHT).toMatch(/<ImageAvatar[\s\S]{0,300}?turnState=\{employeeTurn\?\.state/);
    // 旧分支不许被顶掉
    expect(SPOTLIGHT).toMatch(/case 'real':[\s\S]{0,600}?RealAvatarPlayer/);
    expect(SPOTLIGHT).toContain("import { ImageAvatar } from '../../components/avatar/ImageAvatar'");
  });

  it('形象类型下拉提供「图片形象」，上传后写 avatarModelFilePath（复用字段）', () => {
    expect(MODAL).toMatch(/<option value="image">图片形象<\/option>/);
    expect(MODAL).toContain('pickImageAvatar');
    expect(MODAL).toMatch(/avatarType: 'image'[^}]*avatarModelFilePath: selected/);
    // 预览也必须是解析过的地址（asset:// 在 <img> 里读不了）
    expect(MODAL).toMatch(/const imageAvatarPreviewUrl = useAssetUrl\(/);
  });

  it('共享类型的降级口径把 image 当合法值，旧值仍然降级', () => {
    // 与 avatarTypeLegacyDowngrade.test.ts 同一真相源（这里只防两处漂移）
    const TYPES = readFileSync(
      resolve(__dirname, '../../../../shared-types/src/v2/employee.types.ts'),
      'utf-8',
    );
    expect(TYPES).toMatch(/AvatarType = 'real' \| 'none' \| 'image'/);
    expect(TYPES).toMatch(/if \(raw === 'image'\) return 'image'/);
  });
});
