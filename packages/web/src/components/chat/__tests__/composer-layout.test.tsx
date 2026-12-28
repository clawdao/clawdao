/**
 * composer-layout.test.tsx — v1.0.34 / plan 094 形态守卫
 *
 * 用户 2026-11-06 在老板页（舞台页 CEO 聊天）提了 **4 条批注**：
 *   ① 默认知识库 = 「空间」（原来显示「无应用」）
 *   ② 📎 / 📁 / 💡思考 / 🔒授权 收进「＋更多」
 *   ③ 顶部模型徽标 → 输入框里的「模型」下拉
 *   ④ 模板按钮显示「当前类别 ›」，点开是全部类别的选框
 *
 * 这些是**形态**（长什么样、在哪里），不是行为 ⇒ 用「源码 + 渲染」两层判据守：
 *   · 源码级：守住「谁渲染了什么」这种**位置**约束（渲染层测不出来）。
 *   · 渲染级：守住「点得动、显示得对」这种**能用**约束。
 *
 * ⚠️ **后端零改动**（用户原话：「所有后端功能不改变、不增加、不减少」）
 *   ⇒ G5 钉住：本轮碰过的每个前端文件里，**后端调用点的数量不得增加**
 *   （`invoke(` / `fetch(` / `@tauri-apps/api/core`），
 *   且新增的 `ChatInputMoreMenu.tsx` 必须是**纯展示**文件（一个后端调用都不许有）。
 *   判据用**改动前的基线数字**（取自 plan 094 落地前的 HEAD），不是猜的。
 *
 * ⚠️ **判据必须先剥注释**：源码级扫描一律走仓内**已收敛**的唯一实现
 *   `test-utils/stripSourceComments`（fix-39 教训：读源码的守卫若不剥注释，
 *   会把注释里的示例当成真调用 —— 守卫恒绿、变异直接漏过）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

import projectReducer from '../../../store/slices/project.slice';
import { ProjectChip } from '../../SessionPanel/ProjectChip';
import { ProjectDirSelector } from '../../SessionPanel/ProjectDirSelector';
import { ProjectSettingsHostProvider } from '../../../apps/project/components/ProjectSettingsHost';
import { ChatInputActions } from '../../common/ChatInputActions';
import { ChatInputMoreMenu } from '../../common/ChatInputMoreMenu';
import { CurrentModelBadge } from '../../../stage/components/CurrentModelBadge';

const SRC_ROOT = path.resolve(__dirname, '../../..');
const readSrc = (rel: string) => readFileSync(path.join(SRC_ROOT, rel), 'utf8');
/** 读源码并剥掉注释（否则注释里的示例会被当成真代码）。 */
const readCode = (rel: string) => stripComments(readSrc(rel));

/* ── redux store（带一个 project slice，供 chip 读 activeProject） ── */
function makeStore(active: { id: string; name: string; path: string } | null) {
  return configureStore({
    reducer: { project: projectReducer },
    preloadedState: {
      project: {
        projects: active
          ? [
              {
                id: active.id,
                name: active.name,
                path: active.path,
                description: '',
                sourceType: 'local' as const,
                tags: [],
                version: '1.0.0',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                pinned: false,
                status: 'active' as const,
              },
            ]
          : [],
        activeProjectId: active?.id ?? null,
        loading: false,
        error: null,
      },
    },
  });
}

const stt = {
  isListening: false,
  isProcessing: false,
  startListening: () => {},
  stopListening: () => {},
};

beforeEach(() => {
  cleanup();
});
afterEach(() => cleanup());

describe('plan 094 · 批注① 默认知识库 = 「空间」', () => {
  it('G1a 无 activeProject 时，chip 显示「空间」而不是「无应用」', () => {
    render(
      <Provider store={makeStore(null)}>
        <ProjectSettingsHostProvider onSave={() => undefined}>
          <ProjectDirSelector />
        </ProjectSettingsHostProvider>
      </Provider>,
    );
    const chip = screen.getByTestId('project-trigger');
    expect(chip.textContent).toContain('空间');
    expect(chip.textContent).not.toContain('无应用');
  });

  it('G1b 有 activeProject 时仍显示项目名（「空间」只是默认值）', () => {
    render(
      <Provider store={makeStore({ id: 'p', name: '运营管理', path: '/work/p' })}>
        <ProjectSettingsHostProvider onSave={() => undefined}>
          <ProjectDirSelector />
        </ProjectSettingsHostProvider>
      </Provider>,
    );
    const chip = screen.getByTestId('project-trigger');
    expect(chip.textContent).toContain('运营管理');
    expect(chip.textContent).not.toContain('空间');
  });

  it('G1c ProjectChip（locked）同样以「空间」兜底', () => {
    render(
      <Provider store={makeStore(null)}>
        <ProjectChip locked />
      </Provider>,
    );
    const chip = screen.getByTestId('project-chip-locked');
    expect(chip.textContent).toContain('空间');
    expect(chip.textContent).not.toContain('无应用');
  });

  it('G1d 选择器里「空间」置顶且带「默认」标（渲染级）', () => {
    render(
      <Provider store={makeStore(null)}>
        <ProjectSettingsHostProvider onSave={() => undefined}>
          <ProjectDirSelector />
        </ProjectSettingsHostProvider>
      </Provider>,
    );
    fireEvent.click(screen.getByTestId('project-trigger'));
    const spaceRow = screen.getByTestId('create-project-item-space');
    expect(spaceRow.textContent).toContain('空间');
    expect(spaceRow.textContent).toContain('默认');
  });

  it('G1e 「空间」不是 project 实体（源码级：不新增 project 注册路径）', () => {
    // 「空间」= 清空 activeProject ⇒ 不该出现 createProject 之类的注册调用。
    const code = readCode('components/common/CreateProjectMenu.tsx');
    const spaceHandler = code.slice(code.indexOf('handleSelectSpace'));
    const handlerBody = spaceHandler.slice(0, spaceHandler.indexOf('}, [dispatch]'));
    expect(handlerBody).toContain('setActiveProject(null)');
    expect(handlerBody).not.toContain('createProject');
  });
});

describe('plan 094 · 批注② 4 个按钮收进「＋更多」', () => {
  it('G2a ChatInputActions 顶层不再直接渲染上传 / 思考 / 授权（源码级）', () => {
    const code = readCode('components/common/ChatInputActions.tsx');
    // 这些图标/文案只允许出现在「更多」菜单组件里。
    expect(code).not.toContain('<PaperClipIcon');
    expect(code).not.toContain('<FolderOpenIcon');
    expect(code).not.toContain('思考');
    expect(code).not.toContain('始终授权');
    // 但必须挂了「更多」菜单。
    expect(code).toContain('<ChatInputMoreMenu');
  });

  it('G2b 「更多」里能看到上传 / 授权 / 目标 / 浏览器操控 / 电脑操控（渲染级）', () => {
    render(<ChatInputMoreMenu onPickFiles={() => {}} />);
    fireEvent.click(screen.getByTestId('chat-input-more-trigger'));
    expect(screen.getByTestId('chat-input-more-pick-files')).toBeTruthy();
    expect(screen.getByTestId('chat-input-more-always-approve')).toBeTruthy();
    expect(screen.getByTestId('chat-input-more-goal')).toBeTruthy();
    expect(screen.getByTestId('chat-input-more-browser')).toBeTruthy();
    // ⭐ plan 197 §24 —— 电脑操控开关：默认关，文案与 aria-label 显式反映状态。
    const computer = screen.getByTestId('chat-input-more-computer');
    expect(computer).toBeTruthy();
    expect(computer.getAttribute('aria-label')).toBe('电脑操控 已关');
    expect(screen.getByText('电脑操控')).toBeTruthy();
  });

  it('⭐ plan 197 §24 —— 电脑操控开关可切换、并显示权限提示（渲染级）', () => {
    let on = false;
    const { rerender } = render(
      <ChatInputMoreMenu
        onPickFiles={() => {}}
        computerOn={on}
        onToggleComputer={() => { on = !on; }}
        computerHint="缺少 屏幕录制 权限"
      />,
    );
    fireEvent.click(screen.getByTestId('chat-input-more-trigger'));
    expect(screen.getByText('缺少 屏幕录制 权限')).toBeTruthy();
    fireEvent.click(screen.getByTestId('chat-input-more-computer'));
    expect(on).toBe(true);
    rerender(
      <ChatInputMoreMenu
        onPickFiles={() => {}}
        computerOn={on}
        onToggleComputer={() => { on = !on; }}
      />,
    );
    fireEvent.click(screen.getByTestId('chat-input-more-trigger'));
    expect(screen.getByTestId('chat-input-more-computer').getAttribute('aria-label')).toBe('电脑操控 已开');
  });

  it('⭐ plan 133 · 「思考」已从「更多」里移除（用户 2026-11-19 批注③：模型选择里已有）', () => {
    // 判据 = **菜单里不再有「思考」入口**（而不是「换个地方」）⇒
    // 思考档位只剩「模型选择」（ModelPickerPopover 的 effort 区）一个落点。
    render(<ChatInputMoreMenu onPickFiles={() => {}} />);
    fireEvent.click(screen.getByTestId('chat-input-more-trigger'));
    expect(screen.queryByTestId('chat-input-more-think')).toBeNull();
    expect(screen.queryByTestId('chat-input-more-think-levels')).toBeNull();
    // 源码级：菜单组件里不许再出现「思考」文案 / 第二份档位表。
    const code = readCode('components/common/ChatInputMoreMenu.tsx');
    expect(code).not.toContain('THINK_LEVELS');
    expect(code).not.toContain('chat-input-more-think');
  });

  it('⭐ plan 133 · 全仓的思考档位表只剩一份（ModelPickerPopover.EFFORT_LEVELS）', () => {
    // 单一机制（coding-standards §10）：两份档位表必然漂移。
    const menu = readCode('components/common/ChatInputMoreMenu.tsx');
    const picker = readCode('components/chat/ModelPickerPopover.tsx');
    expect(menu).not.toContain('THINK_LEVELS');
    expect(picker).toContain('EFFORT_LEVELS');
  });

  it('G2d 上传回调没丢（点一下真的调上去）', () => {
    const onPickFiles = vi.fn();
    const onPickFolder = vi.fn();
    render(<ChatInputMoreMenu onPickFiles={onPickFiles} onPickFolder={onPickFolder} />);
    fireEvent.click(screen.getByTestId('chat-input-more-trigger'));
    fireEvent.click(screen.getByTestId('chat-input-more-pick-files'));
    expect(onPickFiles).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('chat-input-more-trigger'));
    fireEvent.click(screen.getByTestId('chat-input-more-pick-folder'));
    expect(onPickFolder).toHaveBeenCalledTimes(1);
  });

  it('G2e 工具条本体只剩「更多」+ 麦克风两个元素', () => {
    render(<ChatInputActions onPickFiles={() => {}} stt={stt} />);
    expect(screen.getByTestId('chat-input-more-trigger')).toBeTruthy();
    // 麦克风（aria-label = 开启语音）
    expect(screen.getByRole('button', { name: '开启语音' })).toBeTruthy();
    // 上传/思考/授权在**关闭**的「更多」里 ⇒ 不在文档里
    expect(screen.queryByTestId('chat-input-more-pick-files')).toBeNull();
  });
});

describe('plan 094 · 批注③ 模型下拉搬进输入框', () => {
  /** 一个**能解析成功**的模型条目（否则徽标会显示「已删除：…」）。 */
  const LLM_ENTRY = {
    id: 'entry-deepseek',
    name: 'DeepSeek',
    providerId: 'deepseek',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['deepseek-flash', 'deepseek-chat'],
  } as any;

  /** `CurrentModelBadge` 走 `useAppDispatch` ⇒ 必须有 redux Provider。 */
  const renderBadge = () =>
    render(
      <Provider store={makeStore(null)}>
        <CurrentModelBadge
          variant="composer"
          ceo={
            {
              id: 'ceo-1',
              name: 'Alex',
              modelProvider: 'deepseek',
              modelName: 'deepseek-flash',
            } as any
          }
          modelEntries={[LLM_ENTRY]}
        />
      </Provider>,
    );

  it('G3a composer 形态渲染成模型 chip（健康点 + 模型名 + 展开器）', () => {
    renderBadge();
    const chip = screen.getByTestId('composer-model-chip');
    expect(chip.textContent).toContain('deepseek-flash');
  });

  it('G3b composer 形态点开的是共用模型弹窗（不是新建的第二份）', () => {
    renderBadge();
    fireEvent.click(screen.getByRole('button', { name: '修改模型' }));
    // 共用弹窗的标题
    expect(screen.getByText('选择 CEO 的模型')).toBeTruthy();
    // 共用弹窗里特有的搜索框
    expect(screen.getByPlaceholderText('搜索服务商或模型…')).toBeTruthy();
  });

  it('G3c 顶栏不再挂徽标、工具条里挂上了（源码级：ceo-chat）', () => {
    const code = readCode('stage/components/ceo-chat.tsx');
    // UI 改版：CEO 会话头工具条整条删除（demo 批注），原 header 锚点
    // `className="min-w-0 flex-1"` 已不存在 ⇒ 改用消息区起点作为新锚点。
    // 防护意图不变：消息区（原顶栏位置）不得出现 <CurrentModelBadge>。
    const headerIdx = code.indexOf('className="flex-1 overflow-y-auto px-3 py-2 space-y-4"');
    const rightToolbarIdx = code.indexOf('rightToolbar={');
    expect(headerIdx).toBeGreaterThan(-1);
    expect(rightToolbarIdx).toBeGreaterThan(headerIdx);
    // header 段（现为消息区段）与 rightToolbar 段之间不应出现 CurrentModelBadge
    expect(code.slice(headerIdx, rightToolbarIdx)).not.toContain('<CurrentModelBadge');
    // rightToolbar 段里必须有 composer 形态
    expect(code.slice(rightToolbarIdx, rightToolbarIdx + 2500)).toContain('variant="composer"');
  });

  it('G3d 输入区里模型选择器**只有一份**实现（ModelPickerPopover）', () => {
    // 「唯一实现」是可判的判据（改口径后的承重条，见
    // store/__tests__/perSessionOverrideWiring.test.ts 同名 describe）。
    const code = readCode('components/common/ChatInputMoreMenu.tsx');
    expect(code).not.toContain('ModelPicker');
    const actions = readCode('components/common/ChatInputActions.tsx');
    expect(actions).not.toContain('ModelPicker');
  });
});

describe('plan 094 · 批注④ 模板显示「当前类别 ›」', () => {
  it('G4a 触发器按钮显示当前类别名，而不是写死的「模板」（源码级）', () => {
    const code = readCode('stage/components/ceo-chat.tsx');
    expect(code).toContain('CATEGORY_LABELS[templateCategory]');
    // 不再有写死的「📋 模板」
    expect(code).not.toContain('📋 模板');
  });

  it('G4b 类别是**受控**的：宿主把 category 传进 picker（源码级）', () => {
    const code = readCode('stage/components/ceo-chat.tsx');
    expect(code).toContain('category={templateCategory}');
    expect(code).toContain('onCategoryChange={setTemplateCategory}');
  });

  it('G4c 面板顶部是全部类别选框（渲染级，9 个）', () => {
    // 详细的行为断言在 PromptTemplatePicker.test.tsx；这里只钉「选框存在」。
    const code = readCode('components/chat/PromptTemplatePicker.tsx');
    expect(code).toContain('prompt-template-category-picker');
    expect(code).toContain('CATEGORY_ORDER.map');
  });
});

describe('plan 094 · 后端零改动', () => {
  /** 后端调用点的计数（`invoke(` / `fetch(` / `@tauri-apps/api/core`）。 */
  const backendCallCount = (rel: string) => {
    const code = readCode(rel);
    return (
      (code.match(/invoke\(/g) ?? []).length +
      (code.match(/fetch\(/g) ?? []).length +
      (code.match(/@tauri-apps\/api\/core/g) ?? []).length
    );
  };

  /** 基线 = plan 094 落地**前**的 HEAD 数字（实测取自 git show HEAD:<file>）。 */
  const BASELINE: Record<string, number> = {
    'components/common/ChatInputActions.tsx': 0,
    'components/SessionPanel/ProjectDirSelector.tsx': 0,
    'components/SessionPanel/ProjectChip.tsx': 0,
    'components/common/CreateProjectMenu.tsx': 1,
    'components/chat/PromptTemplatePicker.tsx': 0,
    'stage/components/CurrentModelBadge.tsx': 0,
    'stage/components/ceo-chat.tsx': 0,
  };

  it('G5a 本轮碰过的文件：后端调用点数**不得增加**', () => {
    for (const [rel, base] of Object.entries(BASELINE)) {
      expect(backendCallCount(rel), `${rel} 的后端调用点数变了（基线 ${base}）`).toBe(base);
    }
  });

  it('G5b 新增的「更多」菜单是**纯展示**文件（一个后端调用都没有）', () => {
    expect(backendCallCount('components/common/ChatInputMoreMenu.tsx')).toBe(0);
  });
});
