/**
 * 「用户中心 / 登录引导」这条链路的守卫（2026-10-11）。
 *
 * 用户连续四次实测反馈，全部是同一处：**已登录用户被当成未登录**。
 * 这一族缺陷的真实形态比「文案没写对」多得多，本文件把它们逐个钉住：
 *
 *  ① 会话判据读了一个 redux 里**根本不存在**的 slice（恒 false）；
 *  ② 会话读取**失败**被当成「确认未登录」；
 *  ③ 已登录分支指向了**错误的组件**（账号桥接弹窗 ≠ 用户中心）；
 *  ④ 余额 / 开关状态这些**客户端已经读得到**的事实，却让用户自己去别处确认。
 *
 * 另有一条结构性纪律：登录态**只能有一个 hook**
 * （`useDdnHubAccountSession`）—— 我在 a88daee2 造过第二个同义实现，已删除。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';

// __dirname = src/components/onboarding/__tests__ ⇒ 上三级才是 src
const SRC = join(__dirname, '..', '..', '..');

const read = (...rel: string[]) =>
  stripSourceComments(readFileSync(join(SRC, ...rel), 'utf8'));

const modal = () => read('components', 'onboarding', 'LLMRequiredModal.tsx');
const app = () => read('App.tsx');
const panel = () => read('components', 'SessionPanel', 'index.tsx');
const accountModal = () => read('components', 'account', 'AccountSessionModal.tsx');

describe('已登录用户不得被引导去登录', () => {
  it('① ⭐⭐ 会话判据必须来自真实读取，不能是 redux 形状猜测', () => {
    // ⚠️ 判据前**必须剥注释**：本文件与源码里都留着那句 `state.account?.session`
    //   的注释来解释它为什么坏 —— 不剥注释会把「解释缺陷」也当成缺陷。
    expect({
      usesCanonicalHook: /useDdnHubAccountSession/.test(panel()),
      noPhantomAccountSlice: !/state\s*\??\.account\??\.session/.test(panel()),
      noPhantomAccountBridgeSlice: !/state\s*\??\.accountBridge\??\.session/.test(panel()),
    }).toEqual({
      usesCanonicalHook: true, noPhantomAccountSlice: true, noPhantomAccountBridgeSlice: true,
    });
  });

  it('② ⭐⭐ 会话读取失败不得直接置「未登录」，且必须重试', () => {
    const a = app();
    const catchBlock = a.slice(a.indexOf('} catch (err) {'), a.indexOf('setAccountSessionLoaded(true);'));
    expect({
      catchSetsNullImmediately: /setAccountSession\(null\)/.test(catchBlock),
      hasRetry: /attempt < 2/.test(a),
    }).toEqual({ catchSetsNullImmediately: false, hasRetry: true });
  });

  it('③ ⭐ 弹窗必须三态分离：未读到时不许渲染「请登录」', () => {
    const m = accountModal();
    expect({
      hasResolvedFlag: /sessionResolved\??:\s*boolean/.test(m),
      loginFormGated: /session === null && sessionResolved/.test(m),
      hasPendingPlaceholder: /session === null && !sessionResolved/.test(m),
    }).toEqual({ hasResolvedFlag: true, loginFormGated: true, hasPendingPlaceholder: true });
  });

  it('④ ⭐⭐ 「用户中心」与「登录 / 注册」必须是两个不同组件', () => {
    const a = app();
    expect({
      userCenterOpensMemberBenefits:
        /onOpenUserCenter=\{\(\) => \{[\s\S]{0,160}?setMemberBenefitsOpen\(true\)/.test(a),
      loginOpensLoginModal:
        /onLogin=\{\(\) => \{[\s\S]{0,220}?setLoginModalOpen\(true\)/.test(a),
      awaitsSessionBeforeOpen: /loadAccountSession\(\)\.finally/.test(a),
    }).toEqual({ userCenterOpensMemberBenefits: true, loginOpensLoginModal: true, awaitsSessionBeforeOpen: true });
  });
});

describe('主卡必须就地可操作（用户诉求：不要让我跳来跳去）', () => {
  it('⑤ ⭐⭐ 余额充足但开关未开 ⇒ 直接给「一键开启」，不许让用户跳转', () => {
    const m = modal();
    // ⭐ 判据必须**截取分支体**，不能用「`if (!gatewayEnabled)` 之后 N 个字符」。
    //   第一版用了 `[\s\S]{0,600}`，结果把**下一个分支**（已开启那一支）的
    //   `action: openUserCenter` 也算了进来 ⇒ 一个想抓的缺陷反而判成「存在」。
    //   窗口式判据在分支相邻时会**泄漏** —— 与「剥注释前先剥注释」同源：
    //   判据的扫描边界必须与被测结构对齐。
    // 边界取「**下一个同级 `if`**」而不是某个字面量 ——
    // 第一版用 `title: ` 当终止符，而分支体自己就以 `title: ` 开头 ⇒ 截出空串。
    // 边界取「下一个同级的 `if (` 或 `return {`，取先到者」——
    // 只认 `if (` 会在**末支是裸 return** 时切穿（第二版踩过），
    // 于是把「已开启」那一支的 `action: openUserCenter` 算了进来。
    const branch = (anchor: string): string => {
      const i = m.indexOf(anchor);
      if (i < 0) return '';
      const from = i + anchor.length;
      const candidates = ['\n    if (', '\n    return {']
        .map((t) => m.indexOf(t, from))
        .filter((x) => x >= 0);
      const j = candidates.length ? Math.min(...candidates) : -1;
      return j < 0 ? m.slice(i) : m.slice(i, j);
    };
    const notEnabled = branch('if (!gatewayEnabled)');

    expect({
      declaresEnableCallback: /onEnableGateway\??:\s*\(\) => void \| Promise<void>/.test(m),
      branchOffersEnable: /onEnableGateway/.test(notEnabled),
      branchLabelEnable: /一键开启/.test(notEnabled),
      // 该分支**不得**只给「打开用户中心」——那正是用户抱怨的跳转
      branchNotJustNavigate: /action: openUserCenter/.test(notEnabled),
    }).toEqual({
      declaresEnableCallback: true, branchOffersEnable: true,
      branchLabelEnable: true, branchNotJustNavigate: false,
    });
  });

  it('⑥ ⭐ 余额 0 ⇒ 动作是**续费**，不是「开通」（他已经开着了）', () => {
    const m = modal();
    expect({ hasTopUp: /去续费/.test(m), exhausted: /算力已用完/.test(m) })
      .toEqual({ hasTopUp: true, exhausted: true });
  });

  it('⑦ ⭐⭐ 余额**读不到** ⇒ 不得说「用完」也不得给「去续费」', () => {
    const m = modal();
    const nullBranch = m.slice(
      m.indexOf('gatewayAvailable == null'),
      m.indexOf('gatewayAvailable <= 0'),
    );
    expect({
      nullBranchExists: nullBranch.length > 0,
      nullBranchDisabled: /disabled: true/.test(nullBranch),
      nullBranchSaysExhausted: /用完/.test(nullBranch),
    }).toEqual({ nullBranchExists: true, nullBranchDisabled: true, nullBranchSaysExhausted: false });
  });

  it('⑧ ⭐ 四态顺序承重：读不到必须**先于**「用完」判据返回', () => {
    const m = modal();
    const iNull = m.indexOf('gatewayAvailable == null');
    const iZero = m.indexOf('gatewayAvailable <= 0');
    const iOff = m.indexOf('if (!gatewayEnabled)');
    expect({ ordered: iNull >= 0 && iNull < iZero && iZero < iOff })
      .toEqual({ ordered: true });
  });

  it('⑨ ⭐ 已登录那一支的文案里不许出现「登录」二字', () => {
    // 已登录分支的全部文案都在 `officialCard` 里；那里出现「登录」就是误导。
    const m = modal();
    const card = m.slice(m.indexOf('const officialCard'), m.indexOf('const gateway = GATEWAY_NOTICES'));
    const loggedOutWords = [...card.matchAll(/'([^']*登录[^']*)'/g)].map((x) => x[1]);
    expect({ loggedOutWordsInLoggedInCard: loggedOutWords })
      .toEqual({ loggedOutWordsInLoggedInCard: [] });
  });
});

describe('接线与单一机制', () => {
  it('⑩ ⭐⭐ App 必须把余额 / 开关态 / 开启动作接进弹窗（否则四态是死的）', () => {
    const a = app();
    expect({
      passesAvailable: /gatewayAvailable=\{officialQuotaAvailable\}/.test(a),
      passesEnabled: /gatewayEnabled=\{officialGatewayEnabled\}/.test(a),
      passesEnable: /onEnableGateway=\{async \(\) => \{[\s\S]{0,260}?setOfficialGatewayEnabled\(true\)/.test(a),
      // 开关判据必须与 OfficialGatewaySwitch 同源（§10）
      samePredicate: /activeModelIds\?\.llm === OFFICIAL_GATEWAY_ENTRY_ID/.test(a),
    }).toEqual({ passesAvailable: true, passesEnabled: true, passesEnable: true, samePredicate: true });
  });

  it('⑪ ⭐ 不得存在第二个同义的登录态 hook（§10）', () => {
    expect({
      duplicateHookGone: !existsSync(join(SRC, 'hooks', 'useDdnHubSession.ts')),
      canonicalHookExists: existsSync(join(SRC, 'hooks', 'useDdnHubAccountSession.ts')),
    }).toEqual({ duplicateHookGone: true, canonicalHookExists: true });
  });

  it('⑫ 空转自证：把判据的核心条件摘掉，结论必须会变', () => {
    // 反向对照：① 与 ⑤ 的判据在「实现回退到写死文案」时都必须变红，
    // 否则它们就只是「断言文件里有某个字符串」。
    const m = modal();
    expect({
      inPlaceEnableIsConditional: /if \(!gatewayEnabled\)/.test(m),
      exhaustedIsConditional: /if \(gatewayAvailable <= 0\)/.test(m),
    }).toEqual({ inPlaceEnableIsConditional: true, exhaustedIsConditional: true });
  });

  it('⑬ ⭐⭐ 余额读不到且**有原因**时，必须显示原因而不是「正在读取」', () => {
    const m = modal();
    // 「正在读取」只在**没有**原因时出现（还在读）
    expect({
      readsRealError: /gatewayBalanceError/.test(m),
      showsReasonInBody: /\$\{gatewayBalanceError\}/.test(m),
      pendingTitleStillExists: /正在读取算力余额/.test(m),
    }).toEqual({ readsRealError: true, showsReasonInBody: true, pendingTitleStillExists: true });
  });

  it('⑭ ⭐ 服务端成功时永远返回明确数字 ⇒ 客户端不得把 0 当「读不到」', () => {
    const app = stripSourceComments(readFileSync(join(SRC, 'App.tsx'), 'utf8'));
    // balanceError 是**独立字段**，而不是拿 available 兜底出来的
    expect({ hasBalanceErrorField: /balanceError/.test(app) }).toEqual({ hasBalanceErrorField: true });
    const thunks = stripSourceComments(
      readFileSync(join(SRC, 'store/officialGatewayThunks.ts'), 'utf8'),
    );
    // ⭐⭐⭐ v1.0.34 / plan 119 —— 传输层（网络 / 解析）的原因**归统一出口所有**
    //   （`services/http/accountFetch.ts`）⇒ thunk 拿到的 `res.error` 已经是
    //   **人话**（带真因）⇒ thunk 的职责变成「**把拿到的原因记下来**」。
    //   ⇒ 守卫跟着搬：「无法连接到账号服务」这句话现在住在**唯一出口**里，
    //     thunk 里必须**原样记下来**（不许自己编一句）。
    const accountFetch = stripSourceComments(
      readFileSync(join(SRC, 'services/http/accountFetch.ts'), 'utf8'),
    );
    expect({
      // 唯一出口拥有这句话（**一份**）
      singleExitOwnsWording: /无法连接到账号服务/.test(accountFetch),
      // thunk 必须把出口给的原因**原样**记下来
      recordsTransportError: /recordBalanceError\(res\.error\)/.test(thunks),
      recordsHttpStatus: /recordBalanceError\(`账号服务返回/.test(thunks),
      recordsParseError: /recordBalanceError\([\s\S]{0,160}?不是合法 JSON/.test(thunks),
      noBareNullOnFailure: !/if \(!res\.ok\) return null;/.test(thunks),
    }).toEqual({
      singleExitOwnsWording: true,
      recordsTransportError: true,
      recordsHttpStatus: true, recordsParseError: true,
      noBareNullOnFailure: true,
    });
  });
});
