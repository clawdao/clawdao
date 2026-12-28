/**
 * v1.0.25 — OnboardingWizard with Step 3 (LLM provider setup) — Plan 29
 *
 * 3-step flow (was 2-step):
 *   Step 1: Create org
 *   Step 2: Choose team template → creates CEO + team employees
 *   Step 3: Choose where the LLM comes from
 *
 * v1.0.25 changes:
 *   - Added Step 3 (configure LLM). User can skip or "complete" (at least
 *     one provider enabled).
 *   - Step 2's "开始使用" button → "继续 →" → setStep(3).
 *   - Reuses the same <ApiProviderConfigForm /> as Settings → ModelTab
 *     "添加大模型" modal, ensuring zero UI drift between the two.
 *   - Banner on App.tsx main view reminds users who skipped until they
 *     configure a provider.
 *
 * v1.0.32 changes (plan 065 E-1 — 官方 LLM 网关 + 注册赠送 100 万算力):
 *   - Step 3 从「只有自有 Key」变成两条并列路径：
 *       A. DDN 官方算力（推荐，注册即赠 100 万算力）
 *       B. 自有 API Key（原表单，原样复用）
 *     两条路径**同时可见**，不做 Tab 切换 —— 首启用户不该先猜「还有别的
 *     选项吗」才看到官方算力。
 *   - A 直接内嵌 <OfficialGatewaySwitch variant="embedded" />，与
 *     「设置 → 模型管理」是同一份组件、同一份开关逻辑（E-3）。
 *   - 「完成配置」的门槛相应放宽为 `官方算力已开启 || 至少一个启用的 provider`。
 *
 * v1.0.32 fix-06 changes（首启向导两处缺陷）:
 *   1. 根容器 `min-h-screen` → `h-screen + overflow-y-auto`，垂直居中
 *      从 `items-center` 换成子元素 `my-auto`。见 return 处那段注释：
 *      `index.html` 的 `html, body { overflow: hidden }` 让任何超出视口的
 *      内容被裁且无法滚动，第三步下半部分（API 密钥框、完成配置按钮）
 *      完全够不到。
 *   2. 第三步两条路径从「同时展开」改成**手风琴**：标题 + 说明始终可见
 *      （保住 E-1 的"两条都要看得见"），只有选中那块展开。理由与取舍见
 *      `llmPath` state 处注释。
 *   3. 关闭按钮的修复不在本文件，见 App.tsx 向导分支 + lifecycle/window-close.ts。
 *
 * Step 1 state (org name / description / id) is preserved across Step 2/3
 * round-trips because the wizard component stays mounted (only `step`
 * changes). This is needed for "返回上一步" from Step 3.
 */

import React, { useState, useCallback, useMemo } from 'react';
import { useSelector } from 'react-redux';
import { useAppDispatch } from '../store/hooks';
import { createOrg, setCurrentOrg } from '../store/slices/org.slice';
import { createEmployee, fetchEmployees } from '../store/slices/employee.slice';
import { ApiProviderConfigForm } from './model-management/ApiProviderConfigForm';
import { OfficialGatewaySwitch } from './model-management/OfficialGatewaySwitch';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../services/llm';
import { invoke } from '../services/tauri';
// ⭐ 批注（2026-12-13 十六次）—— 协议确认放进首启向导「创建团队」那一步（必选），
//   全文仍由「关于」里同一个查看器提供。
import { LegalDocumentDialog, type LegalDocumentKind } from './legal/LegalDocumentDialog';
import type { RootState } from '../store';
import type { AvatarType } from '@clawdao/shared-types';

type TeamTemplate = 'live' | 'dev' | null;

interface TeamMember {
  name: string;
  title: string;
  role: 'director' | 'member';
  templateId?: string;
  avatarType: AvatarType;
  capabilities: string[];
  systemPrompt?: string;
}

/**
 * ⭐⭐⭐ v1.0.39 / plan 186 W2 —— **模板里不许写死模型**。
 *
 * ## 事故（2026-12-11 真机）
 *
 *   首启向导的「开发团队」模板里写着
 *   `modelProvider: 'anthropic'` / `modelName: 'claude-3-opus'`
 *   （直播模板同理：`openai` / `gpt-4o`）⇒
 *   **建出来的员工从第一天起就钉在一个「本机目录里根本不存在的模型」上**。
 *
 *   实测（真机 `clawdao.db`）：Arch / Codey / Rusty 三行的
 *   `model_provider='anthropic'`、`model_name='claude-3-opus' / 'claude-3-sonnet' /
 *   'claude-3-haiku'` ⇒ 每次派工都撞同一句
 *   `Pinned model not found: anthropic/claude-3-opus. The model is not in the
 *   sidecar's catalog` ⇒ **这三个人永远派不动**。
 *
 * ## 为什么不能靠「用户自己去设置里改」
 *
 *   ① 用户**看不到**这个 pin 的来源（界面只显示一个下拉框）；
 *   ② 新建员工时**没有**任何提示说「这个模型不存在」；
 *   ③ 错误只在下一次**派工**时才冒出来，而那时用户早就忘了当初开过向导。
 *
 * ## 正确做法
 *
 *   模板只描述**角色与人设**；模型由「跟随 CEO」兜底
 *   （`employees.model_provider=''` ⇒ 每次调用读 CEO 当前模型）——
 *   这正是 CEO 自己（Alex）在同一段代码里已经有的写法（它从不带 model 字段）。
 *
 * ⭐ 守卫：`packages/web/src/components/__tests__/onboardingTemplateModelPin.test.ts`
 *   （断言模板里没有任何硬编码的 provider / model）。
 *
 * ⭐ 导出（plan 186）：守卫测试要能**直接断言这份数据** ⇒ 必须导出。
 *   （导出本身不改变运行时行为。）
 */
export const TEAM_TEMPLATES: Record<
  string,
  { name: string; description: string; members: TeamMember[] }
> = {
  live: {
    name: '直播团队',
    description: '包含主播 Lisa、中控 Jason、客服 Luna，适合直播带货场景',
    members: [
      {
        name: 'Lisa',
        title: '主播',
        role: 'member',
        templateId: 'live-streamer',
        avatarType: 'none',
        capabilities: ['live-streaming', 'voice-interaction'],
        systemPrompt: '你是 Lisa，一个充满活力的直播主播...',
      },
      {
        name: 'Jason',
        title: '中控',
        role: 'member',
        templateId: 'operator',
        avatarType: 'none',
        capabilities: ['live-control', 'data-monitoring'],
        systemPrompt: '你是 Jason，一个细心的中控运营...',
      },
      {
        name: 'Luna',
        title: '客服',
        role: 'member',
        templateId: 'support',
        avatarType: 'none',
        capabilities: ['customer-service'],
        systemPrompt: '你是 Luna，一个耐心的客服人员...',
      },
    ],
  },
  dev: {
    name: '开发团队',
    description: '包含架构师 Arch、工程师 Codey、测试 Rusty，适合软件研发场景',
    members: [
      {
        name: 'Arch',
        title: '架构师',
        role: 'member',
        avatarType: 'none',
        capabilities: ['strategic-planning', 'code-development'],
        systemPrompt: '你是 Arch，一个经验丰富的软件架构师...',
      },
      {
        name: 'Codey',
        title: '工程师',
        role: 'member',
        avatarType: 'none',
        capabilities: ['code-development', 'data-analysis'],
        systemPrompt: '你是 Codey，一个高效的软件工程师...',
      },
      {
        name: 'Rusty',
        title: '测试工程师',
        role: 'member',
        avatarType: 'none',
        capabilities: ['code-development', 'data-analysis'],
        systemPrompt: '你是 Rusty，一个严谨的测试工程师...',
      },
    ],
  },
};

interface OnboardingWizardProps {
  onComplete?: () => void;
}

export const OnboardingWizard: React.FC<OnboardingWizardProps> = ({ onComplete }) => {
  const dispatch = useAppDispatch();
  // Selector for "已添加 N 个 provider" counter and "完成配置" enable logic.
  //
  // ⚠️ 2026-11-03 —— selector **不许**现算 `.filter()`：
  //   每次调用都新建一个数组 ⇒ 引用必变 ⇒ react-redux 的快照比对永远判定
  //   「变了」⇒ **任何** store 变化都触发重渲染（React #185 的放大器之一）。
  //   ⇒ 只取**稳定引用**，过滤挪到渲染期用 useMemo 做。
  const modelEntries = useSelector((state: RootState) => state.model.entries);
  const apiEntries = useMemo(
    () => modelEntries.filter((e) => e.category === 'api'),
    [modelEntries],
  );
  const anyProviderEnabled = apiEntries.some((e) => e.enabled);
  // v1.0.32 plan 065 E-1 — 官方算力开启时，Step 3 已经有可用模型。
  // 判定读 activeModelIds（实际生效的真相）而不是 entry.enabled。
  const gatewayOn = useSelector(
    (state: RootState) => state.model.activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID
  );
  const llmReady = anyProviderEnabled || gatewayOn;

  // Step 1: Create org
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [orgName, setOrgName] = useState('');
  const [orgDescription, setOrgDescription] = useState('');
  const [orgLoading, setOrgLoading] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);

  // ⭐ 批注（2026-12-13 十六次）——「别的客户端不弹窗，是因为注册/初始化时必须同意协议」：
  //   把协议确认放到**创建团队**这一步（必选），并允许同一步顺便开启体验改进计划。
  //   · `agreed` = 必选：不勾选不让创建（按钮 disabled + handler 双保险）；
  //   · `telemetryOptIn` = **默认勾选**（用户可在这一步取消，也可之后在设置里关）。
  const [agreed, setAgreed] = useState(false);
  const [telemetryOptIn, setTelemetryOptIn] = useState(true);
  const [legalKind, setLegalKind] = useState<LegalDocumentKind | null>(null);

  // Step 2: Choose team
  const [selectedTemplate, setSelectedTemplate] = useState<TeamTemplate>(null);
  const [teamLoading, setTeamLoading] = useState(false);
  const [createdEmployees, setCreatedEmployees] = useState<string[]>([]);

  // Step 3: 两条互斥路径的手风琴展开态（v1.0.32 fix-06）。
  //
  // 为什么是手风琴而不是 Tab（2026-10-14 用户拍板）：
  //   - 两条路径是**互斥**的，同时展开会把页面撑到 ~1000px，在
  //     `body { overflow: hidden }` 的全局约束下半屏内容够不到。
  //   - 但 E-1 刻意要求「两条同时可见」，理由是首启用户不该先猜
  //     「还有别的选项吗」才看到官方算力 —— 纯 Tab 会推翻它。
  //   - 手风琴两者兼得：标题 + 说明**始终可见**（不丢可见性），
  //     只有选中那一块展开（省掉高度）。
  //
  // 默认展开官方算力：它标着「推荐」且新用户拿到算力的第一份来源就是它。
  // null = 两块都收起（用户点了当前展开的那张卡片的标题）。
  const [llmPath, setLlmPath] = useState<'gateway' | 'ownkey' | null>('gateway');
  const toggleLlmPath = useCallback((path: 'gateway' | 'ownkey') => {
    setLlmPath((prev) => (prev === path ? null : path));
  }, []);

  const handleCreateOrg = useCallback(async () => {
    if (!orgName.trim()) return;
    // ⭐ 批注（2026-12-13 十六次）—— 协议是**必选**：没勾选不许往下走
    //   （按钮同时 disabled，这里是双保险，防回车/合成事件绕过）。
    if (!agreed) {
      setOrgError('请先阅读并同意《用户协议》与《隐私政策》，再创建团队');
      return;
    }
    setOrgLoading(true);
    setOrgError(null);
    try {
      const result = await dispatch(
        createOrg({
          name: orgName.trim(),
          description: orgDescription.trim() || undefined,
        })
      ).unwrap();
      dispatch(setCurrentOrg(result));
      setOrgId(result.id);
      // ⭐ 「顺便把遥测打开」：这一步的勾选就是一次明确同意（sidecar 侧
      //   `setTelemetryOptIn` 会顺手把 `consentVersion` 补齐）。
      //   失败只 warn —— 遥测是锦上添花，绝不能挡住「创建团队」。
      if (telemetryOptIn) {
        try {
          await invoke('telemetry_set_opt_in', { uxOptIn: true, crashOptIn: true });
        } catch (err) {
          console.warn('[OnboardingWizard] telemetry opt-in failed:', err);
        }
      }
      setStep(2);
    } catch (err: any) {
      setOrgError(err?.value || err?.message || (typeof err === 'string' ? err : String(err)) || '创建组织失败');
    } finally {
      setOrgLoading(false);
    }
  }, [dispatch, orgName, orgDescription, agreed, telemetryOptIn]);

  const handleChooseTemplate = useCallback(
    async (templateId: TeamTemplate) => {
      if (!orgId || !templateId) return;
      setSelectedTemplate(templateId);
      setTeamLoading(true);

      const template = TEAM_TEMPLATES[templateId];
      const created: string[] = [];

      // Create CEO Alex first
      try {
        await dispatch(
          createEmployee({
            name: 'Alex',
            title: 'CEO',
            role: 'director',
            orgId,
            avatarType: 'none',
            capabilities: ['task-decomposition', 'team-management', 'strategic-planning'],
            knowledgeBaseIds: [],
            channels: [],
            systemPrompt: '你是 Alex，团队的CEO...',
          })
        ).unwrap();
        created.push('Alex');

        // Create each team member
        for (const member of template.members) {
          await dispatch(
            createEmployee({
              name: member.name,
              title: member.title,
              role: member.role,
              orgId,
              avatarType: member.avatarType,
              capabilities: member.capabilities,
              knowledgeBaseIds: [],
              channels: [],
              // ⭐ v1.0.39 / plan 186 W2 —— **不传 modelProvider / modelName**
              //   ⇒ 落库成空串 ⇒ 语义是「跟随 CEO」
              //   ⇒ CEO 换了模型，这些员工下一轮自动跟上（UI 文案原话）。
              systemPrompt: member.systemPrompt,
            })
          ).unwrap();
          created.push(member.name);
        }

        setCreatedEmployees(created);
        dispatch(fetchEmployees(orgId));
      } catch (err) {
        console.error('[OnboardingWizard] Failed to create team:', err);
      } finally {
        setTeamLoading(false);
      }
    },
    [dispatch, orgId]
  );

  // Step 3 actions
  const handleSkipLlm = useCallback(() => {
    // v1.0.25 — banner in App.tsx will keep reminding; no flag needed.
    onComplete?.();
  }, [onComplete]);

  const handleCompleteLlm = useCallback(() => {
    onComplete?.();
  }, [onComplete]);

  return (
    // ── 为什么是 h-screen + overflow-y-auto，而不是 min-h-screen ──────
    // `index.html` 有 `html, body { overflow: hidden }`（主壳层是固定桌面
    // 布局，全局禁掉了文档滚动），而 `min-h-screen` 只保证**至少**一屏高 ——
    // 内容更高时容器自己变高，超出视口的部分被 body 直接裁掉，且因为
    // body 不滚动，滚轮和滚动条全都无效。
    //
    // 2026-10-14 实测症状：第三步把「官方算力」+「自有 API Key」两块同时
    // 展开（后者是固定 420px 的双栏表单），整页 ~1000px > 视口，下半部分
    // （API 密钥输入框、完成配置按钮）**完全无法到达**。
    //
    // `h-screen` + `overflow-y-auto` 让容器恒为视口高、超出部分在容器内部
    // 滚动。垂直居中用子元素的 `my-auto` 而不是 `items-center`：auto margin
    // 在空间不足时不会像 align-items:center 那样把内容顶出容器上方（那个
    // 溢出方向是滚回去也够不到的）。
    <div className="h-screen bg-claude-bg flex justify-center items-start overflow-y-auto">
      <div className="w-full max-w-2xl my-auto px-8 py-8">
        {/* Logo */}
        <div className="text-center mb-8">
          <img src="/logo.svg" alt="亿检智能体" className="w-24 h-24 mx-auto mb-3" />
          <h1 className="text-2xl font-bold text-claude-text">欢迎使用亿检智能体</h1>
          <p className="text-sm text-claude-textSecondary mt-1">
            快速搭建你的数字员工团队
          </p>
        </div>

        {/* Step 1: Create Org */}
        {step === 1 && (
          <div className="bg-claude-surface border border-claude-border rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-claude-text">
              第一步：创建组织
            </h2>

            {orgError && (
              <div className="bg-red-500/10 border border-red-500/20 rounded px-3 py-2 text-sm text-red-500">
                {orgError}
              </div>
            )}

            {orgId ? (
              // v1.0.25 Plan 29 — return-from-Step-2 path. Org has already
              // been written to the DB; treat Step 1 as read-only to avoid
              // duplicate orgs. Org name/description can be edited later in
              // Settings.
              <div className="bg-claude-surfaceInset border border-claude-border rounded-lg p-4 space-y-2">
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-claude-textSecondary">已创建组织</span>
                  <span className="font-medium text-claude-text">{orgName || '未命名'}</span>
                </div>
                {orgDescription && (
                  <p className="text-xs text-claude-textSecondary">{orgDescription}</p>
                )}
                <p className="text-xs text-claude-textTertiary">
                  如需修改组织名/描述，请到设置 → 组织管理
                </p>
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">
                    组织名称
                  </label>
                  <input
                    type="text"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder="例如: 我的直播团队"
                    className="w-full bg-claude-surfaceInset border border-claude-border rounded px-3 py-2.5 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent"
                    onKeyDown={(e) => e.key === 'Enter' && handleCreateOrg()}
                  />
                </div>

                <div>
                  <label className="block text-xs text-claude-textSecondary mb-1">
                    描述（可选）
                  </label>
                  <textarea
                    value={orgDescription}
                    onChange={(e) => setOrgDescription(e.target.value)}
                    placeholder="简单的组织描述..."
                    rows={2}
                    className="w-full bg-claude-surfaceInset border border-claude-border rounded px-3 py-2 text-sm text-claude-text placeholder-claude-textSecondary focus:outline-none focus:ring-1 focus:ring-claude-accent resize-none"
                  />
                </div>
              </>
            )}

            {!orgId && (
              <div
                className="rounded-lg border border-claude-border bg-claude-surfaceInset px-3 py-2.5 space-y-2"
                data-testid="onboarding-consent"
              >
                <label className="flex items-start gap-2 text-xs leading-5 text-claude-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    className="mt-0.5 accent-claude-accent"
                    data-testid="onboarding-consent-agree"
                  />
                  <span>
                    我已阅读并同意
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); setLegalKind('terms'); }}
                      className="mx-0.5 underline underline-offset-2 hover:text-claude-accent"
                      data-testid="onboarding-consent-open-terms"
                    >
                      《用户协议》
                    </button>
                    与
                    <button
                      type="button"
                      onClick={(e) => { e.preventDefault(); setLegalKind('privacy'); }}
                      className="mx-0.5 underline underline-offset-2 hover:text-claude-accent"
                      data-testid="onboarding-consent-open-privacy"
                    >
                      《隐私政策》
                    </button>
                    <span className="text-claude-textTertiary">（必选，同意后才能创建团队）</span>
                  </span>
                </label>
                <label className="flex items-start gap-2 text-xs leading-5 text-claude-textSecondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={telemetryOptIn}
                    onChange={(e) => setTelemetryOptIn(e.target.checked)}
                    className="mt-0.5 accent-claude-accent"
                    data-testid="onboarding-consent-telemetry"
                  />
                  <span>
                    同时开启「体验改进计划」：匿名使用统计与崩溃诊断，帮我们把产品做稳；
                    可随时在 设置 →「隐私与数据」关闭。（不含聊天正文、提示词、文件内容、绝对路径）
                  </span>
                </label>
              </div>
            )}

            <button
              onClick={() => {
                if (orgId) {
                  setStep(2);
                } else {
                  handleCreateOrg();
                }
              }}
              disabled={orgLoading || (!orgId && (!orgName.trim() || !agreed))}
              className="w-full bg-claude-accent text-white rounded-lg py-2.5 text-sm font-medium hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {orgLoading ? '创建中...' : orgId ? '继续 →' : '创建组织'}
            </button>
          </div>
        )}

        {/* Step 2: Choose Team Template */}
        {step === 2 && (
          <div className="bg-claude-surface border border-claude-border rounded-xl overflow-hidden">
            <div className="p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-claude-text mb-1">
                  第二步：选择团队模板
                </h2>
                <p className="text-sm text-claude-textSecondary">
                  快速创建预配置的团队，你也可以稍后在设置中调整
                </p>
              </div>

              <div className="space-y-3">
                {Object.entries(TEAM_TEMPLATES).map(([id, template]) => (
                  <button
                    key={id}
                    onClick={() => handleChooseTemplate(id as TeamTemplate)}
                    disabled={teamLoading}
                    className={`w-full text-left bg-claude-surfaceInset border rounded-lg p-4 transition-colors ${
                      selectedTemplate === id
                        ? 'border-claude-accent bg-claude-accent/5'
                        : 'border-claude-border hover:border-claude-accent/50'
                    } disabled:opacity-50`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <h3 className="text-sm font-semibold text-claude-text">
                        {template.name}
                      </h3>
                      {selectedTemplate === id && (
                        <span className="text-xs text-claude-accent">已选择</span>
                      )}
                    </div>
                    <p className="text-xs text-claude-textSecondary">
                      {template.description}
                    </p>
                    <div className="flex flex-wrap gap-1 mt-2">
                      {template.members.map((m) => (
                        <span
                          key={m.name}
                          className="text-xs bg-claude-border rounded px-1.5 py-0.5 text-claude-textSecondary"
                        >
                          {m.name} · {m.title}
                        </span>
                      ))}
                    </div>
                  </button>
                ))}
              </div>

              {teamLoading && (
                <div className="text-center py-2 text-sm text-claude-textSecondary">
                  正在创建团队...
                </div>
              )}

              {/* Created feedback — lives inside the same card so the
                  whole step is one self-contained block. v1.0.25 Plan 29. */}
              {createdEmployees.length > 0 && (
                <div className="bg-green-500/5 border border-green-500/20 rounded-lg p-3">
                  <div className="flex items-center gap-2 mb-2">
                    <h3 className="text-sm font-semibold text-green-500">
                      已添加 ✓
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {createdEmployees.map((name) => (
                      <span
                        key={name}
                        className="text-xs bg-green-500/10 text-green-500 rounded px-2 py-1"
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Nav bar — return + continue on one row, mirrors Step 3's
                footer so the two intermediate steps share the same
                affordance. Continue is disabled until a team is created. */}
            <div className="bg-claude-surfaceInset border-t border-claude-border px-6 py-3 flex items-center justify-between gap-3">
              <button
                onClick={() => setStep(1)}
                className="text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
              >
                ← 返回上一步
              </button>
              <button
                onClick={() => setStep(3)}
                disabled={createdEmployees.length === 0}
                title={createdEmployees.length === 0 ? '请先选择模板并创建团队' : ''}
                className="bg-green-500 text-white rounded-lg py-2 px-5 text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
              >
                继续 →
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Choose where the LLM comes from (v1.0.32 plan 065 E-1) */}
        {step === 3 && (
          <div className="bg-claude-surface border border-claude-border rounded-xl overflow-hidden">
            <div className="p-6 space-y-4">
              <div className="flex items-baseline justify-between">
                <div>
                  <h2 className="text-base font-semibold text-claude-text">
                    第三步：配置大模型
                  </h2>
                  <p className="text-sm text-claude-textSecondary mt-1">
                    两种方式任选其一，点标题展开对应配置（也可以以后再改或暂时跳过）
                  </p>
                </div>
                <span className="text-xs text-claude-textSecondary whitespace-nowrap">
                  {gatewayOn
                    ? '官方算力已开启'
                    : apiEntries.length > 0
                      ? `已添加 ${apiEntries.length} 个`
                      : '尚未配置'}
                </span>
              </div>

              {/* ── 两条互斥路径：手风琴（v1.0.32 fix-06）──────────────
                  E-1 原本要求两条路径「同时可见、不做 Tab 切换」，理由是
                  首启用户不该先猜「还有别的选项吗」。这里保留可见性 ——
                  两张卡片的标题和说明始终露出，只有选中那块的内容展开 ——
                  同时把整页高度从 ~1000px 压回单块。
                  展开态用 aria-expanded 暴露，键盘/读屏可用。 */}
              <div className="space-y-3">
                <div
                  className={`rounded-lg border transition-colors ${
                    llmPath === 'gateway'
                      ? 'border-claude-accent bg-claude-accent/5'
                      : 'border-claude-border'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleLlmPath('gateway')}
                    aria-expanded={llmPath === 'gateway'}
                    className="w-full text-left p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-claude-text">
                          用亿检链官方算力
                        </h3>
                        <span className="shrink-0 text-[10px] rounded-full bg-claude-accent/10 text-claude-accent px-2 py-0.5">
                          推荐
                        </span>
                        {/* 高亮边框现在表示"展开了这一块"，所以真实生效状态
                            必须单独标出来，否则展开自有 Key 时会把"官方算力
                            其实开着"这件事从界面上抹掉。 */}
                        {gatewayOn && (
                          <span className="shrink-0 text-[10px] rounded-full bg-green-500/10 text-green-500 px-2 py-0.5">
                            已开启
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 text-xs text-claude-textSecondary">
                        {llmPath === 'gateway' ? '收起' : '展开'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-claude-textSecondary">
                      注册即赠 100 万算力，不用准备 API Key，聊天和所有 AI 员工都能直接用。
                    </p>
                  </button>
                  {/* 开关组件与「设置 → 模型管理」是同一个，勾选行为、
                      失败提示、登录入口全部一致（E-3）。 */}
                  {llmPath === 'gateway' && (
                    <div className="px-4 pb-4">
                      <OfficialGatewaySwitch variant="embedded" />
                    </div>
                  )}
                </div>

                {/* 复用与「设置 → 模型管理 → 添加大模型」完全相同的表单，
                    两条路径不会出现配置漂移。 */}
                <div
                  className={`rounded-lg border transition-colors ${
                    llmPath === 'ownkey'
                      ? 'border-claude-accent bg-claude-accent/5'
                      : 'border-claude-border'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleLlmPath('ownkey')}
                    aria-expanded={llmPath === 'ownkey'}
                    className="w-full text-left p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="text-sm font-semibold text-claude-text">
                        用自己的 API Key
                      </h3>
                      <span className="shrink-0 text-xs text-claude-textSecondary">
                        {llmPath === 'ownkey' ? '收起' : '展开'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-claude-textSecondary">
                      用 OpenAI、DeepSeek、Kimi 等任意平台的 Key，自己掌握额度和账单。
                    </p>
                  </button>
                  {llmPath === 'ownkey' && (
                    <div className="px-4 pb-4">
                      <ApiProviderConfigForm
                        defaultSelectedProviderId="openai"
                        onSaved={() => {
                          // Form auto-resets internally; wizard stays open so the
                          // user can add more providers. The "已添加 N 个" counter
                          // (header) re-renders from the store.
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Action bar — distinguished from the form area with a tinted
                background, matching the visual weight of Step 1's primary
                button and Step 2's success card. v1.0.25 Plan 29. */}
            <div className="bg-claude-surfaceInset border-t border-claude-border px-6 py-3 flex items-center justify-between gap-3">
              <button
                onClick={() => setStep(2)}
                className="text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
              >
                ← 返回上一步
              </button>
              <div className="flex items-center gap-3">
                <div className="flex flex-col items-end gap-0.5">
                  <button
                    onClick={handleSkipLlm}
                    className="px-4 py-2 text-sm text-claude-textSecondary hover:text-claude-text transition-colors"
                  >
                    暂时跳过
                  </button>
                  {/* v1.0.25 Plan 29 — hint sits right under the skip button
                      so it answers the implicit "what if I skip?" question. */}
                  <p className="text-[10px] text-claude-textTertiary leading-tight pr-1">
                    跳过之后，可去【设置】-【模型管理】配置
                  </p>
                </div>
                <button
                  onClick={handleCompleteLlm}
                  disabled={!llmReady}
                  title={!llmReady ? '开启官方算力，或至少配置一个启用的 provider 才能完成' : ''}
                  className="bg-green-500 text-white rounded-lg py-2 px-5 text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  完成配置 →
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {legalKind && (
        <LegalDocumentDialog kind={legalKind} onClose={() => setLegalKind(null)} />
      )}
    </div>
  );
};

export default OnboardingWizard;
