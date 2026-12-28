/**
 * OnboardingWizard Step 3 — 官方算力 / 自有 Key 两条并列路径（E-1）+ 手风琴（fix-06）。
 *
 * 这个测试守的东西：
 *   1. 官方算力这条路径在首启就**看得见**（不是藏在一个 Tab 后面）——
 *      这是 E-1 的核心，也是手风琴方案必须保住的东西（标题+说明常显，
 *      只有选中那块展开）。fix-06 只改「同时展开」不改「同时可见」。
 *   2. 勾了官方算力就能点「完成配置」——旧逻辑只看有没有启用的 provider，
 *      会把「用官方算力」的用户永远卡在第三步。
 *   3. fix-06 的手风琴互斥：展开一块必须收起另一块。
 *   4. fix-06 的可滚动容器：根容器必须有 overflow-y-auto，否则内容超出
 *      视口时被 `index.html` 的 body{overflow:hidden} 裁掉（真实故障）。
 *
 * <OfficialGatewaySwitch /> 与 <ApiProviderConfigForm /> 都 mock 掉：它们各自
 * 已有独立测试，这里要验的是**向导的编排**，不是这两个组件的内部行为。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../store/slices/org.slice', () => ({
  createOrg: (arg: any) => ({
    type: 'org/createOrg',
    unwrap: () => Promise.resolve({ id: 'org-1', name: arg.name }),
  }),
  setCurrentOrg: () => ({ type: 'org/setCurrentOrg' }),
}));

vi.mock('../../store/slices/employee.slice', () => ({
  createEmployee: (arg: any) => ({
    type: 'employee/create',
    unwrap: () => Promise.resolve({ id: `emp-${arg.name}`, ...arg }),
  }),
  fetchEmployees: () => ({ type: 'employee/fetch' }),
}));

vi.mock('../model-management/ApiProviderConfigForm', () => ({
  ApiProviderConfigForm: () => <div data-testid="api-provider-form">API 表单</div>,
}));

// 只保留开关的「是否生效」输出：真正的开关行为在
// components/model-management/__tests__/OfficialGatewaySwitch.test.tsx。
vi.mock('../model-management/OfficialGatewaySwitch', () => ({
  OfficialGatewaySwitch: () => <div data-testid="official-gateway-switch">官方算力开关</div>,
}));

// ⭐ 批注（2026-12-13 十六次）—— 创建团队时「顺便打开遥测」走的是 sidecar 命令。
const invokeMock = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('../../services/tauri', () => ({ invoke: invokeMock }));

import { OnboardingWizard } from '../OnboardingWizard';
import modelReducer from '../../store/modelSlice';
import { OFFICIAL_GATEWAY_ENTRY_ID, buildOfficialGatewayEntry } from '../../services/llm';

function makeStore(opts: { gatewayOn?: boolean } = {}) {
  return configureStore({
    reducer: { model: modelReducer },
    preloadedState: {
      model: {
        entries: [{ ...buildOfficialGatewayEntry([]), id: OFFICIAL_GATEWAY_ENTRY_ID, enabled: true }],
        activeModelIds: {
          llm: opts.gatewayOn ? OFFICIAL_GATEWAY_ENTRY_ID : 'api-llm-deepseek-1',
          stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

/** 走完 Step 1 / Step 2，落到 Step 3。 */
async function goToStep3(store: any) {
  render(
    <Provider store={store}>
      <OnboardingWizard />
    </Provider>,
  );

  fireEvent.change(screen.getByPlaceholderText('例如: 我的直播团队'), {
    target: { value: '我的团队' },
  });
  // ⭐ 批注（2026-12-13 十六次）—— 协议是必选，先勾选再创建团队。
  fireEvent.click(screen.getByTestId('onboarding-consent-agree'));
  fireEvent.click(screen.getByText('创建组织'));

  await screen.findByText('第二步：选择团队模板');
  fireEvent.click(screen.getByText('直播团队'));

  await waitFor(() => expect(screen.getByText('继续 →')).not.toBeDisabled());
  fireEvent.click(screen.getByText('继续 →'));

  await screen.findByText('第三步：配置大模型');
}

describe('OnboardingWizard — Step 3', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows both path titles + descriptions (E-1 visibility survives the accordion)', async () => {
    await goToStep3(makeStore());

    // 标题与说明必须**同时**可见 —— E-1 的原意是「不让用户先猜还有没有
    // 别的选项」。fix-06 只把「同时展开」换成「同时可见 + 选中才展开」。
    expect(screen.getByText('用亿检链官方算力')).toBeTruthy();
    expect(screen.getByText(/注册即赠 100 万算力/)).toBeTruthy();
    expect(screen.getByText('用自己的 API Key')).toBeTruthy();
    expect(screen.getByText(/任意平台的 Key/)).toBeTruthy();
  });

  it('expands only the recommended path by default (fix-06)', async () => {
    await goToStep3(makeStore());

    expect(screen.getByTestId('official-gateway-switch')).toBeTruthy();
    // 自有 Key 那块默认收起 —— 这正是把整页从 ~1000px 压回单块的地方。
    expect(screen.queryByTestId('api-provider-form')).toBeNull();
  });

  it('accordion is mutually exclusive: expanding one collapses the other', async () => {
    await goToStep3(makeStore());

    fireEvent.click(screen.getByText('用自己的 API Key'));
    expect(screen.getByTestId('api-provider-form')).toBeTruthy();
    expect(screen.queryByTestId('official-gateway-switch')).toBeNull();

    fireEvent.click(screen.getByText('用亿检链官方算力'));
    expect(screen.getByTestId('official-gateway-switch')).toBeTruthy();
    expect(screen.queryByTestId('api-provider-form')).toBeNull();
  });

  it('clicking the expanded card title collapses it (both closed is reachable)', async () => {
    await goToStep3(makeStore());

    fireEvent.click(screen.getByText('用亿检链官方算力'));
    expect(screen.queryByTestId('official-gateway-switch')).toBeNull();
    // 都收起时，「完成配置」仍按真实状态判定（这里 gatewayOn=false → 禁用）。
    expect(screen.getByText('完成配置 →').closest('button')!.disabled).toBe(true);
  });

  it('root container scrolls — body has overflow:hidden so min-h-screen clips (fix-06)', async () => {
    // 这条守的是一个真实故障：index.html 里 `html, body { overflow: hidden }`
    // 禁掉了文档滚动，向导根容器若只有 min-h-screen，内容超出视口的部分
    // 会被裁掉且滚不动（用户报「下半屏够不到」）。所以必须自己滚动。
    const { container } = render(
      <Provider store={makeStore()}>
        <OnboardingWizard />
      </Provider>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain('overflow-y-auto');
    expect(root.className).toContain('h-screen');
    // 垂直居中必须靠子元素的 auto margin：align-items:center 在内容超高时
    // 会把内容顶到容器上方，那个方向是滚回去也够不到的。
    expect(root.className).not.toContain('items-center');
    expect((root.firstElementChild as HTMLElement).className).toContain('my-auto');
  });

  it('keeps "完成配置" disabled when neither path is set up', async () => {
    await goToStep3(makeStore({ gatewayOn: false }));

    const complete = screen.getByText('完成配置 →').closest('button')!;
    expect(complete.disabled).toBe(true);
  });

  it('unlocks "完成配置" for an official-quota user — the E-1 gate change', async () => {
    await goToStep3(makeStore({ gatewayOn: true }));

    const complete = screen.getByText('完成配置 →').closest('button')!;
    expect(complete.disabled).toBe(false);
  });

  it('reports the official-quota state in the header instead of a provider count', async () => {
    await goToStep3(makeStore({ gatewayOn: true }));
    expect(screen.getByText('官方算力已开启')).toBeTruthy();
  });

  it('still lets the user skip the whole step', async () => {
    const onComplete = vi.fn();
    render(
      <Provider store={makeStore({ gatewayOn: false })}>
        <OnboardingWizard onComplete={onComplete} />
      </Provider>,
    );

    fireEvent.change(screen.getByPlaceholderText('例如: 我的直播团队'), {
      target: { value: '我的团队' },
    });
    fireEvent.click(screen.getByTestId('onboarding-consent-agree'));
    fireEvent.click(screen.getByText('创建组织'));
    await screen.findByText('第二步：选择团队模板');
    fireEvent.click(screen.getByText('直播团队'));
    await waitFor(() => expect(screen.getByText('继续 →')).not.toBeDisabled());
    fireEvent.click(screen.getByText('继续 →'));
    await screen.findByText('第三步：配置大模型');

    fireEvent.click(screen.getByText('暂时跳过'));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});

describe('首启向导 · 创建团队前的协议确认（批注 2026-12-13 十六次）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockResolvedValue({});
  });

  function renderWizard() {
    render(
      <Provider store={makeStore()}>
        <OnboardingWizard />
      </Provider>,
    );
    fireEvent.change(screen.getByPlaceholderText('例如: 我的直播团队'), {
      target: { value: '我的团队' },
    });
  }

  it('协议必选：没勾选时「创建组织」不可点', () => {
    renderWizard();
    expect(screen.getByTestId('onboarding-consent')).toBeTruthy();
    expect(screen.getByText('创建组织').closest('button')).toBeDisabled();

    fireEvent.click(screen.getByTestId('onboarding-consent-agree'));
    expect(screen.getByText('创建组织').closest('button')).not.toBeDisabled();
  });

  it('创建团队时默认「顺便打开遥测」（opt-in 写 sidecar）', async () => {
    renderWizard();
    // 默认勾选
    expect((screen.getByTestId('onboarding-consent-telemetry') as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByTestId('onboarding-consent-agree'));
    fireEvent.click(screen.getByText('创建组织'));

    await screen.findByText('第二步：选择团队模板');
    expect(invokeMock).toHaveBeenCalledWith('telemetry_set_opt_in', {
      uxOptIn: true,
      crashOptIn: true,
    });
  });

  it('取消遥测勾选 ⇒ 不写 opt-in（用户拒绝不被偷偷打开）', async () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('onboarding-consent-agree'));
    fireEvent.click(screen.getByTestId('onboarding-consent-telemetry'));

    fireEvent.click(screen.getByText('创建组织'));
    await screen.findByText('第二步：选择团队模板');

    expect(invokeMock).not.toHaveBeenCalledWith('telemetry_set_opt_in', expect.anything());
  });

  it('《隐私政策》《用户协议》可从这一步直接打开全文', () => {
    renderWizard();
    fireEvent.click(screen.getByTestId('onboarding-consent-open-privacy'));
    expect(screen.getByTestId('legal-doc-dialog-privacy')).toBeTruthy();
    fireEvent.click(screen.getByTestId('legal-doc-close-privacy'));

    fireEvent.click(screen.getByTestId('onboarding-consent-open-terms'));
    expect(screen.getByTestId('legal-doc-dialog-terms')).toBeTruthy();
    // 只是看文档，不应该顺手把「同意」勾上
    expect((screen.getByTestId('onboarding-consent-agree') as HTMLInputElement).checked).toBe(false);
  });
});
