/**
 * plan 065 Δ280 —— 「我的权益」不许再长出**没有数据源的数字**。
 *
 * ── 缺陷（先于守卫存在） ────────────────────────────────────────────────
 *   `services/membershipService.ts` 整体返回一份**硬编码**的快照：
 *     pointsLabel: '0' / energyLabel: '0.00K' /
 *     plan: { tierLabel: '终身版', expiresAt: '2036/5/6',
 *             daysRemaining: 3516, devicesUsed: 3 }
 *   它自己的注释写着 "returns a **mocked** snapshot" ⇒ 不是「忘了接」，
 *   是**接了另一条不存在的数据源**。而这个快照的**唯一**渲染方
 *   `MemberBenefitsModal` 挂在 `App.tsx:1883` —— 点自己头像**一步**可达，
 *   比设置页「账号与算力」（两步、且已接真账本）**更显眼**。
 *
 *   危害不是「显示错了一个数」，而是本 plan 的头号铁律被顶穿了：
 *   写死的 `'0'` 是「不知道不许显示成 0」（Δ47/Δ70）的**最坏形式** ——
 *   它不是「读不到」，是**假装读到了**。
 *
 * ── 为什么这里钉的是**布局**而不是行为 ──────────────────────────────────
 *   行为（「界面上显示的是不是账本上的数」）由同目录的
 *   `MemberBenefitsModal.test.tsx` 用**渲染**覆盖 —— 把 redux 状态喂进去
 *   再断言屏幕，那才真的覆盖了「显示的东西来自状态」。
 *   本文件只钉一件渲染测试看不见的事：
 *   **这个 service 本身不许再持有任何「量」的字段**。
 *   留着字段形状就等于给下一个人留一个「填真值」的位置，
 *   而填进去的多半又是一个假值（服务端 `/v1/balance` 根本不返回它们）。
 *
 * ── 剥注释（Δ166 收敛出来的公共件） ─────────────────────────────────────
 *   `membershipService.ts` 的文件头**逐字写着**这些字段名（解释为什么删），
 *   不剥注释的话下面每一条断言都会被注释满足 ⇒ 恒绿。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { stripSourceComments } from '../../../test-utils/stripSourceComments';

const SRC = join(__dirname, '..', '..', '..');
const SERVICE = join(SRC, 'services', 'membershipService.ts');
const MODAL = join(SRC, 'components', 'account', 'MemberBenefitsModal.tsx');
/**
 * ⚠️ plan 065 Δ280 收尾（2026-10-10）：**头像菜单那一行也在这批幽灵值里**。
 *
 * 缺陷：Δ280 把 `membershipService.ts` 的假数据源删了，却漏了 `App.tsx`
 * 里同一批值的**第二份 JSX 副本**（写死的「终身版」+「剩 3516 天」）。
 * 而本守卫当时只钉了 service 与弹窗两个文件 —— 于是
 * 「删掉一份假数据」被当成了「这类假数据已经没有了」。
 *
 * ⇒ 教训与 Δ166 同源：**收尾动作 = 全仓扫一遍那份值的每个副本**，
 *   不是「删掉我找到的那一处」。假数据尤其危险：它长得极像正常数据，
 *   搜字段名（tierLabel / daysRemaining）搜不到 —— 那第二份是**纯字面量**。
 * ⇒ 判据因此只能钉**字面量**（'终身版' / '3516'），钉不到字段名。
 */
const APP_SHELL = join(SRC, 'App.tsx');

/**
 * 被删掉的那些字段名。
 *
 * ⚠️ 刻意**逐个列全**而不是写一个正则前缀：`expiresAt` / `devicesUsed`
 *   在别处（`officialGatewaySlice` 的额度条目）是**真字段**，
 *   写宽一点就会把正确的代码判成违规 —— 那样的守卫会被「加个 disable」绕过。
 */
const GHOST_FIELDS = [
  'pointsLabel',
  'energyLabel',
  'tierLabel',
  'daysRemaining',
  'devicesUsed',
  'benefitsEmptyLabel',
];

describe('Δ280 membershipService 不得再持有「量」', () => {
  it('① 防空抽：两个文件都读得到，且剥注释这一步本身有效', () => {
    const raw = readFileSync(SERVICE, 'utf8');
    expect(raw.length, 'membershipService.ts 读不到或为空 —— 本组守卫整体空转').toBeGreaterThan(300);
    expect(readFileSync(MODAL, 'utf8').length, 'MemberBenefitsModal.tsx 读不到').toBeGreaterThan(1000);

    // 自证：文件头注释里**确实**写着这些名字（它解释为什么删），
    // 所以「剥完就没了」这件事必须先被证明，否则下面的断言可能一直在数注释。
    //
    // ⚠️ 判据用**计数**而不是 `includes`：`includes` 在这里恒为 true ——
    //   夹具里那行**代码**本来就合法地含 `pointsLabel`，剥完也该留着它。
    //   首版写成 `expect(stripped.includes(...)).toBe(false)`，首跑就红了，
    //   而真相是判据反了（Δ278 同族：量具报错 ≠ 被测对象有缺陷）。
    const fixture = [
      `// pointsLabel 是写死的（已删）`,
      `/* energyLabel 同样 */`,
      `const keep = { pointsLabel: '0' };`,
    ].join('\n');
    const count = (s: string) => (s.match(/pointsLabel/g) || []).length;
    expect(count(fixture), '夹具前提不成立：注释里应当出现字段名').toBe(2);
    expect(
      count(stripSourceComments(fixture)),
      '剥完必须只剩代码里那一处 —— 否则 ②⑤ 的断言会一直数注释（恒绿）',
    ).toBe(1);
    expect(stripSourceComments(fixture)).toContain("const keep = { pointsLabel: '0' };");
  });

  it('② 剥完的源码里一个幽灵字段名都不许有', () => {
    const src = stripSourceComments(readFileSync(SERVICE, 'utf8'));
    for (const field of GHOST_FIELDS) {
      expect(
        src.includes(field),
        `membershipService.ts 的代码里又出现了 ${field} —— `
        + '这个 service 只该提供营销素材（4 张能力卡），'
        + '任何「量」都必须来自 officialGatewaySlice',
      ).toBe(false);
    }
  });

  it('③ MembershipInfo 恰好只剩 features 一个字段', () => {
    const src = stripSourceComments(readFileSync(SERVICE, 'utf8'));
    const block = src.match(/export interface MembershipInfo \{([\s\S]*?)\}/);
    expect(block, 'MembershipInfo 的形状变了 —— 下面按字段逐个数的前提不成立').toBeTruthy();
    const keys = (block![1].match(/^\s*(\w+)\??:/gm) ?? []).map((s) => s.trim().replace(/[?:]/g, ''));
    expect(keys, `MembershipInfo 现在有 ${JSON.stringify(keys)} —— 只该有 features`).toEqual(['features']);
  });

  it('④ 返回的对象里只有 features，且 4 张能力卡不带任何数字字段', () => {
    const src = stripSourceComments(readFileSync(SERVICE, 'utf8'));
    const returned = src.match(/return \{([\s\S]*?)\n {4}\};/);
    expect(returned, 'getMembershipInfo 的返回形状变了 —— 本条按 features 键数').toBeTruthy();
    const topKeys = (returned![1].match(/^\s{6}(\w+):/gm) ?? []).map((s) => s.trim().replace(':', ''));
    expect(topKeys).toEqual(['features']);

    // 每张卡只允许 key / title / description / iconKind / accent
    const cardKeys = new Set(
      (returned![1].match(/\{ key: '[^']+', title: '[^']+', description: '[^']+',\s*iconKind: '[^']+',\s*accent: '[^']+' \}/g) ?? [])
        .flatMap((card) => (card.match(/(\w+):/g) ?? []).map((k) => k.replace(':', ''))),
    );
    expect(
      [...cardKeys].sort(),
      '能力卡里出现了预期之外的字段 —— 营销素材里不该有「量」',
    ).toEqual(['accent', 'description', 'iconKind', 'key', 'title']);
    expect(
      (src.match(/\{ key: '/g) ?? []).length,
      '能力卡不是 4 张 —— 渲染测试（MemberBenefitsModal.test.tsx ⑬）按 4 张钉，'
      + '两处不一致说明其中一处的前提过期了',
    ).toBe(4);
  });
});

describe('Δ280 界面上不许再出现那批写死的值', () => {
  it('⑤ MemberBenefitsModal 的代码里没有旧的 mock 值', () => {
    const src = stripSourceComments(readFileSync(MODAL, 'utf8'));
    // '0.00K' / '终身版' / '2036/5/6' / '3516' / '我的点数' / '大模型能量' / '设备'
    // —— 全是删掉的那批。注意 **2026 会出现**（到期文案里没有，但保险起见
    // 只查 '2036'），所以这里逐个列全而不是写前缀通配。
    for (const ghost of ['0.00K', '终身版', '2036/5/6', '3516', '我的点数', '大模型能量', '设备']) {
      expect(
        src.includes(ghost),
        `MemberBenefitsModal.tsx 的代码里又出现了「${ghost}」—— `
        + '这些是没有数据源的概念，界面上不该留（留一个永久的「—」只会让人以为页面坏了）',
      ).toBe(false);
    }
  });

  it('⑥ 弹窗的数字必须经过共享的格式化纯函数（不许自己拼）', () => {
    const src = stripSourceComments(readFileSync(MODAL, 'utf8'));
    expect(
      /import\s*\{[^}]*\bformatQuota\b[^}]*\}\s*from\s*'[^']*utils\/quotaFormat'/.test(src),
      '弹窗没有从 utils/quotaFormat 取 formatQuota —— 额度格式化必须是单一机制',
    ).toBe(true);
    expect(
      /\btokens\s*\/|\*\s*10000|\*\s*1e4|\*\s*100_000/.test(src),
      '弹窗里出现了自己算「万」的表达式 —— 那是客户端自算，必然与服务端漂移',
    ).toBe(false);
  });

  /**
   * ⚠️ plan 065 Δ280 收尾（2026-10-10）：**全仓副本守卫**。
   *
   * 背景：`App.tsx` 头像菜单里写死过「终身版 / 剩 3516 天」，
   * 而 ⑤ 只扫 `MemberBenefitsModal.tsx` ⇒ 那份副本一路绿灯地留到了用户眼前。
   * ⇒ 本条把同一批**字面量**扩到 `App.tsx`。
   *
   * ⚠️ 判据为什么只能用字面量、不能用字段名：那份副本是纯 JSX 文本，
   *   没有 `tierLabel` / `daysRemaining` 这种字段名可搜。
   *   ⇒ **想守住这类谎报，只能钉它显示出来的那几个字**。
   */
  it('⑦ App.tsx 头像菜单里没有同一批写死的值', () => {
    const src = stripSourceComments(readFileSync(APP_SHELL, 'utf8'));
    for (const ghost of ['终身版', '3516', '0.00K', '2036/5/6']) {
      expect(
        src.includes(ghost),
        `App.tsx 的代码里又出现了「${ghost}」—— `
        + '头像菜单那一行必须显示 officialGatewaySlice 的真实余额，'
        + '不能是任何写死的会员身份（任何登录用户看到的都会一模一样）',
      ).toBe(false);
    }
  });

  /**
   * 反向判据：修掉假值之后，这一格必须**接上真值源**，
   * 否则最省事的「修法」就是把整行删掉 —— 那是把谎报换成静默，
   * 「我的权益」入口就没了。
   */
  it('⑧ App.tsx 那一行的额度取自 officialGatewaySlice（不许兜底成 0）', () => {
    const src = stripSourceComments(readFileSync(APP_SHELL, 'utf8'));
    expect(
      /officialGateway\??\.balance\??\.available/.test(src),
      'App.tsx 没有从 officialGatewaySlice 读 available —— 额度必须与顶栏药丸同源',
    ).toBe(true);
    expect(
      /available\s*\|\|\s*0|available\s*\?\?\s*0/.test(src),
      'available 被兜底成 0 了 —— 「读不到」必须保持 null（Δ70），'
      + '否则界面会显示「剩余算力 0」这个确定的错误结论',
    ).toBe(false);
    // 数字必须经过共享格式化，不许在 App.tsx 里自己拼「万」
    expect(
      /formatQuota\(officialQuotaAvailable\)/.test(src),
      'App.tsx 没用共享的 formatQuota —— 额度格式化必须是单一机制（Δ170）',
    ).toBe(true);
  });
});
