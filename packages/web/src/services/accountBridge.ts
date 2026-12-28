// @ts-nocheck
import type { DdnHubPublishConnection } from '@clawdao/shared-types';
import { CONFIG_KEYS } from '../config';
import { localStore } from './store';
import { getAccountBaseUrl } from './ddnHubConfig';
// ⭐⭐⭐ plan 119 —— 打账号服务的**唯一出口**（sidecar 代理 ⇒ 绕开 CORS 预检）。
// ⭐⭐⭐ plan 141 —— 信封语义（成功判定 / 错误文案 / 请求封装）也收成了**唯一一份**
//   （`services/http/ddnHubApi`）⇒ 客户端凭证模块（`services/accountClientToken`）
//   不再各写一份「什么算成功 / 失败文案从哪取」。
import {
  requestDdnHub,
  type DdnHubApiEnvelope,
} from './http/ddnHubApi';
// ⭐ plan 141 —— 凭证失效时的**唯一提示出口**（幂等：一次失效只提示一次）。
import { notifyAccountAuthFailure, resetAccountAuthFailureNotice } from './accountAuthFailure';
// ⭐ plan 141 —— 客户端专用凭证（`lims_`）的协议层。
//   ⚠️ 本模块**不**反向 import 它（`accountClientToken` 也不 import 本模块）
//   ⇒ 无循环依赖。
import { API_TOKEN_PREFIX, rotateClientToken } from './accountClientToken';

export interface DdnHubAccountSession {
  status: 'connected';
  displayName: string;
  email: string;
  daoName: string;
  daoId: string;
  roleLabel: string;
  avatarUrl?: string;
  connectedAt: string;
  source: 'credentials';
  baseUrl?: string;
  authToken?: string;
  refreshToken?: string;
  username?: string;
  permissions?: string[];
  availableDaos?: DdnHubDaoSummary[];
  /**
   * ⭐ 2026-11-27（plan fix-08）：**「还没选定操作组织」**。
   *
   * 触发条件：账号属于**多个** DAO 组织，而服务端没能给出「当前组织」
   * （三个 current 字段都空、列表里也没有 current 标记）。
   *
   * 为什么要有这个显式状态：以前这里静默取 `items[0]` ——
   * 结果是**界面显示的组织**与**服务端实际写入的组织**分家
   * （yx 是通证科技的管理员，客户端却显示区块链教育 DAO）。
   * 选错组织 = 内容发错地方，所以这里宁可「不选」，也不替他挑。
   */
  needsDaoSelection?: boolean;
  /**
   * ⭐ plan 141 —— 凭证**种类**。
   *
   * · `api-token` = 服务端专为桌面端签发的 `lims_` API 访问令牌
   *   （独立生命周期 / 可吊销 / 可轮换 / 绑 DAO）—— **当前形态**；
   * · `session-jwt` = 网页端那张用户会话 JWT（旧协议，保留兼容，
   *   等旧客户端退役后移除）。
   *
   * 为什么必须记下来：`lims_` **不是 JWT、没有 `exp`** ⇒ 本地读不出过期时间
   * ⇒ 「凭证还有效吗」只能由服务端 401 来回答（见 `services/authTokenExpiry.ts`）。
   */
  credentialKind?: DdnHubCredentialKind;
  /**
   * ⭐ plan 141 —— `lims_` 令牌在服务端的 uuid（`POST /api/v1/user/api-tokens` 返回）。
   *
   * 有它 ⇒ 客户端可以**自助轮换**自己的凭证
   * （`POST /api/v1/user/api-tokens/:uuid/refresh`）⇒ 桌面端不再依赖网页端续命。
   */
  tokenUuid?: string;
}

/** plan 141 —— 桌面端持有的凭证种类。 */
export type DdnHubCredentialKind = 'session-jwt' | 'api-token';

export interface DdnHubDaoSummary {
  daoId: string;
  daoName: string;
  roleLabel: string;
  isCurrent: boolean;
}

interface StoredAuthState {
  ddnHub?: DdnHubAccountSession | null;
}

/**
 * plan 141 —— 旧协议（网页端把**用户会话 JWT** 直接交给桌面端）的入参。
 *
 * ⚠️ 过渡期保留：新协议走 `loginWithClientToken`。
 * ⚠️ 这条路径把网页端的凭证交给了桌面端 ⇒ 两端生命周期被绑在一起
 *   （网页端 token 过期 ⇒ 桌面端全哑）。等旧客户端退役后整条删除。
 */
interface LoginViaCallbackInput {
  token: string;
  state: string;
}

/**
 * plan 141 —— 新协议（客户端专用凭证）的入参。
 *
 * `token` 是服务端**专为这台桌面端**签发的 `lims_` API 访问令牌；
 * `tokenUuid` 是它在服务端的 uuid（用于自助轮换）。
 */
interface LoginWithClientTokenInput {
  token: string;
  state: string;
  tokenUuid?: string;
  daoId?: string;
}

interface SyncCredentialSessionInput {
  baseUrl: string;
  authToken: string;
  refreshToken?: string;
  username?: string;
  /** plan 141 —— 凭证种类（`api-token` = 服务端专为桌面端签发的 `lims_`）。 */
  credentialKind?: DdnHubCredentialKind;
  /** plan 141 —— `lims_` 令牌的服务端 uuid（自助轮换用）。 */
  tokenUuid?: string;
}

interface DdnHubSessionResponse {
  user?: {
    username?: string;
    nickname?: string;
    avatar?: string;
    currentDaoId?: string;
  };
  currentDAO?: {
    id?: string;
    uuid?: string;
    name?: string;
    role?: string;
  };
  permissions?: string[];
}

interface DdnHubProfileResponse {
  user?: {
    username?: string;
    nickname?: string;
    email?: string;
    avatar?: string;
    role?: {
      name?: string;
      code?: string;
    } | string;
  };
  currentDao?: {
    id?: string;
    name?: string;
  };
}

interface DdnHubDaoListResponse {
  items?: Array<{
    id?: string;
    uuid?: string;
    daoId?: string;
    name?: string;
    role?: {
      name?: string;
      code?: string;
    } | string;
    roleCode?: string;
    current?: boolean;
    isCurrent?: boolean;
    dao?: {
      id?: string;
      name?: string;
    };
  }>;
  currentDao?: {
    id?: string;
    name?: string;
  };
}

interface DdnHubDaoListItem {
  id?: string;
  uuid?: string;
  daoId?: string;
  name?: string;
  role?: {
    name?: string;
    code?: string;
  } | string;
  roleCode?: string;
  current?: boolean;
  isCurrent?: boolean;
  dao?: {
    id?: string;
    name?: string;
  };
}

const DEFAULT_DDN_HUB_BASE_URL = getAccountBaseUrl();

const normalizeText = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim();
};

const normalizeBaseUrl = (value: unknown): string => normalizeText(value).replace(/\/+$/, '');

const resolveAvatarUrl = (avatar: unknown, baseUrl?: string): string | undefined => {
  const normalizedAvatar = normalizeText(avatar);
  if (!normalizedAvatar) {
    return undefined;
  }

  if (/^https?:\/\//i.test(normalizedAvatar) || /^data:/i.test(normalizedAvatar)) {
    return normalizedAvatar;
  }

  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) {
    return normalizedAvatar;
  }

  try {
    return new URL(normalizedAvatar, `${normalizedBaseUrl}/`).toString();
  } catch {
    return normalizedAvatar;
  }
};

const normalizePermissions = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => normalizeText(item))
    .filter(Boolean);
};

const formatRoleLabel = (role: unknown): string => {
  const normalized = normalizeText(role);
  if (!normalized) {
    return '';
  }

  const lower = normalized.toLowerCase();
  if (lower === 'daocreator') {
    return 'DAO 创建者';
  }
  if (lower === 'daoadmin' || lower === 'admin') {
    return 'DAO 管理员';
  }
  if (lower === 'daomember' || lower === 'member') {
    return 'DAO 成员';
  }

  return normalized;
};

const resolveRoleValue = (value: unknown): string => {
  if (!value || typeof value !== 'object') {
    return normalizeText(value);
  }

  const record = value as Record<string, unknown>;
  return normalizeText(record.name) || normalizeText(record.code);
};

const resolveDaoItemId = (item: DdnHubDaoListItem | undefined): string => {
  return normalizeText(item?.daoId)
    || normalizeText(item?.dao?.id)
    || normalizeText(item?.uuid)
    || normalizeText(item?.id);
};

const resolveDaoItemName = (item: DdnHubDaoListItem | undefined): string => {
  return normalizeText(item?.dao?.name) || normalizeText(item?.name);
};

const resolveCurrentDao = (
  sessionPayload: DdnHubSessionResponse | null,
  profilePayload: DdnHubProfileResponse | null,
  daoPayload: DdnHubDaoListResponse | null,
) => {
  const currentDao = sessionPayload?.currentDAO;
  if (currentDao && (normalizeText(currentDao.name) || normalizeText(currentDao.id) || normalizeText(currentDao.uuid))) {
    return {
      daoId: normalizeText(currentDao.uuid) || normalizeText(currentDao.id),
      daoName: normalizeText(currentDao.name),
      roleLabel: formatRoleLabel(currentDao.role),
    };
  }

  const profileCurrentDao = profilePayload?.currentDao;
  if (profileCurrentDao && (normalizeText(profileCurrentDao.name) || normalizeText(profileCurrentDao.id))) {
    return {
      daoId: normalizeText(profileCurrentDao.id),
      daoName: normalizeText(profileCurrentDao.name),
      roleLabel: '',
    };
  }

  const daoPayloadCurrent = daoPayload?.currentDao;
  if (daoPayloadCurrent && (normalizeText(daoPayloadCurrent.name) || normalizeText(daoPayloadCurrent.id))) {
    return {
      daoId: normalizeText(daoPayloadCurrent.id),
      daoName: normalizeText(daoPayloadCurrent.name),
      roleLabel: '',
    };
  }

  const items = Array.isArray(daoPayload?.items) ? daoPayload.items : [];
  // ⭐ 2026-11-27（plan fix-08）：**不再静默取列表第一个**。
  //
  //   事故：yx 是「通证科技」的管理员，客户端「用户中心」却显示「区块链教育 DAO」。
  //   原因：服务端三个 current 字段都没给出 ⇒ 这里回落 `items[0]`
  //   ⇒ **界面显示的组织**与**服务端实际写入的组织**（按令牌绑定）分家，
  //   用户以为发给了 A 组织，内容其实落在 B 组织。
  //
  //   现在的规则：
  //   · 服务端明确标了 current ⇒ 用它；
  //   · 只有一个组织 ⇒ 就是它（无歧义，不该让用户多一步操作）；
  //   · 多个组织且**没有任何** current 标记 ⇒ **不猜**，
  //     交由用户显式选择（见 needsDaoSelection）。
  const preferredDao = items.find((item) => item?.current || item?.isCurrent)
    ?? items.find((item) => resolveDaoItemId(item) === normalizeText(sessionPayload?.user?.currentDaoId))
    ?? (items.length === 1 ? items[0] : undefined);

  return {
    daoId: preferredDao ? resolveDaoItemId(preferredDao) : '',
    daoName: preferredDao ? resolveDaoItemName(preferredDao) : '',
    roleLabel: formatRoleLabel(resolveRoleValue(preferredDao?.role) || preferredDao?.roleCode),
    /**
     * ⭐ 2026-11-27（plan fix-08）：「有多个组织、但服务端没说当前是哪个」。
     *   ⇒ 客户端**必须让用户显式选**，不能替他挑一个（挑错 = 内容发错组织）。
     */
    needsDaoSelection: !preferredDao && items.length > 1,
  };
};

const extractAvailableDaos = (
  sessionPayload: DdnHubSessionResponse | null,
  profilePayload: DdnHubProfileResponse | null,
  daoPayload: DdnHubDaoListResponse | null,
): DdnHubDaoSummary[] => {
  const currentDaoId = normalizeText(sessionPayload?.currentDAO?.uuid)
    || normalizeText(sessionPayload?.currentDAO?.id)
    || normalizeText(sessionPayload?.user?.currentDaoId)
    || normalizeText(profilePayload?.currentDao?.id)
    || normalizeText(daoPayload?.currentDao?.id);
  const items = Array.isArray(daoPayload?.items) ? daoPayload.items : [];

  return items
    .map((item) => ({
      daoId: resolveDaoItemId(item),
      daoName: resolveDaoItemName(item),
      roleLabel: formatRoleLabel(resolveRoleValue(item.role) || item.roleCode),
      isCurrent: Boolean(item.current || item.isCurrent)
        || (resolveDaoItemId(item) === currentDaoId),
    }))
    .filter((item) => item.daoId || item.daoName);
};

const buildCredentialSession = (
  input: SyncCredentialSessionInput,
  sessionPayload: DdnHubSessionResponse | null,
  profilePayload: DdnHubProfileResponse | null,
  daoPayload: DdnHubDaoListResponse | null,
): DdnHubAccountSession => {
  const daoSummary = resolveCurrentDao(sessionPayload, profilePayload, daoPayload);
  const displayName = normalizeText(profilePayload?.user?.nickname)
    || normalizeText(sessionPayload?.user?.nickname)
    || normalizeText(profilePayload?.user?.username)
    || normalizeText(sessionPayload?.user?.username)
    || normalizeText(input.username)
    || normalizeText(profilePayload?.user?.email);

  if (!displayName) {
    throw new Error('Failed to resolve DDN Hub account display name');
  }

  return {
    status: 'connected',
    displayName,
    email: normalizeText(profilePayload?.user?.email),
    daoName: daoSummary.daoName,
    daoId: daoSummary.daoId,
    // ⭐ 2026-11-27（plan fix-08）：多个组织且服务端没说当前是哪个 ⇒ 必须让用户显式选。
    needsDaoSelection: daoSummary.needsDaoSelection,
    roleLabel: daoSummary.roleLabel || formatRoleLabel(resolveRoleValue(profilePayload?.user?.role)),
    avatarUrl: resolveAvatarUrl(
      normalizeText(profilePayload?.user?.avatar) || normalizeText(sessionPayload?.user?.avatar),
      input.baseUrl,
    ),
    connectedAt: new Date().toISOString(),
    source: 'credentials',
    baseUrl: normalizeBaseUrl(input.baseUrl),
    authToken: normalizeText(input.authToken),
    refreshToken: normalizeText(input.refreshToken) || undefined,
    username: normalizeText(input.username) || undefined,
    // ⭐ plan 141 —— 凭证种类与令牌 uuid 必须**跟着凭证一起落盘**：
    //   下次冷启动读回来时才知道「这是一张 `lims_` 令牌，可以自助轮换」。
    credentialKind: input.credentialKind
      ?? (normalizeText(input.authToken).startsWith(API_TOKEN_PREFIX)
        ? 'api-token'
        : 'session-jwt'),
    tokenUuid: normalizeText(input.tokenUuid) || undefined,
    permissions: normalizePermissions(sessionPayload?.permissions),
    availableDaos: extractAvailableDaos(sessionPayload, profilePayload, daoPayload),
  };
};

export const getPublishConnectionFromAccountSession = (
  session: DdnHubAccountSession | null | undefined,
): DdnHubPublishConnection | null => {
  if (!session || session.source !== 'credentials') {
    return null;
  }

  const baseUrl = normalizeBaseUrl(session.baseUrl);
  const authToken = normalizeText(session.authToken);

  if (!baseUrl || !authToken) {
    return null;
  }

  return {
    baseUrl,
    authMode: 'bearer',
    authToken,
  };
};

const normalizeSession = (value: unknown): DdnHubAccountSession | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  if (record.source !== 'credentials') {
    return null;
  }

  const displayName = normalizeText(record.displayName);
  const authToken = normalizeText(record.authToken);
  if (!displayName) {
    return null;
  }

  if (!authToken) {
    return null;
  }

  return {
    status: 'connected',
    displayName,
    email: normalizeText(record.email),
    daoName: normalizeText(record.daoName),
    daoId: normalizeText(record.daoId),
    roleLabel: normalizeText(record.roleLabel),
    avatarUrl: resolveAvatarUrl(record.avatarUrl, record.baseUrl as string | undefined),
    connectedAt: normalizeText(record.connectedAt) || new Date().toISOString(),
    source: 'credentials',
    baseUrl: normalizeBaseUrl(record.baseUrl) || undefined,
    authToken,
    refreshToken: normalizeText(record.refreshToken) || undefined,
    username: normalizeText(record.username) || undefined,
    // ⭐ plan 141 —— 新字段必须**跟着凭证一起读回来**（否则冷启动后
    //   「这是不是一张可轮换的 API 令牌」这个信息就丢了）。
    credentialKind: (
      record.credentialKind === 'api-token' || record.credentialKind === 'session-jwt'
        ? record.credentialKind
        : (authToken.startsWith(API_TOKEN_PREFIX) ? 'api-token' : 'session-jwt')
    ),
    tokenUuid: normalizeText(record.tokenUuid) || undefined,
    permissions: normalizePermissions(record.permissions),
    availableDaos: Array.isArray(record.availableDaos)
      ? record.availableDaos
        .map((item) => {
          if (!item || typeof item !== 'object') {
            return null;
          }

          const daoRecord = item as Record<string, unknown>;
          const daoId = normalizeText(daoRecord.daoId);
          const daoName = normalizeText(daoRecord.daoName);
          if (!daoId && !daoName) {
            return null;
          }

          return {
            daoId,
            daoName,
            roleLabel: normalizeText(daoRecord.roleLabel),
            isCurrent: Boolean(daoRecord.isCurrent),
          };
        })
        .filter((item): item is DdnHubDaoSummary => Boolean(item))
      : [],
  };
};

/**
 * ddn-hub 会话变化事件。
 *
 * 桌面端没有全局账号 store（凭证归 `accountBridgeService` 管，见 ADR-045），
 * 所以「登录成功 / 切换 DAO / 登出」需要一个广播点，否则每个关心登录态的
 * 组件都得自己轮询 `getSession()`。
 *
 * `persistSession` 是会话**唯一**的写入点（登录、刷新、切 DAO、登出都走它），
 * 在这里广播一次即可覆盖全部路径 —— 不需要在每个调用方各发一遍。
 */
export const ACCOUNT_SESSION_CHANGED_EVENT = 'clawdao:account-session-changed';

const persistSession = async (nextSession: DdnHubAccountSession | null): Promise<void> => {
  const authState = (await localStore.getItem<StoredAuthState>(CONFIG_KEYS.AUTH)) ?? {};
  await localStore.setItem(CONFIG_KEYS.AUTH, {
    ...authState,
    ddnHub: nextSession,
  });

  // ⭐ plan 141 —— 会话重新建立 ⇒ 「凭证已失效」的提示闸门重新打开。
  //   否则用户重新登录后，下一次 401 会被上一轮留下的「已提示过」标记吞掉
  //   ⇒ 用户再次看到「点了没反应」。
  if (nextSession) {
    resetAccountAuthFailureNotice();
  }

  // 落盘成功后再广播：监听方重新读时必须已经读得到新值。
  window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_CHANGED_EVENT));
};

class AccountBridgeService {
  async getSession(): Promise<DdnHubAccountSession | null> {
    const authState = await localStore.getItem<StoredAuthState>(CONFIG_KEYS.AUTH);
    return normalizeSession(authState?.ddnHub);
  }

  // ponytail: 唯一登录入口。桌面端只负责弹出系统浏览器让用户在
  // limschain.com 完成登录，再由 deep-link (`clawdao://auth/callback`) 把
  // JWT 喂回来。下游所有读 token 的地方 (CEO session / 觉知岛智能体 /
  // marketplace / 发布连接器) 都通过 `accountSession.authToken` 或
  // `getPublishConnectionFromAccountSession` 间接拿到，零下游改动。
  //
  // ⚠️ plan 141 —— **旧协议**（网页端把用户会话 JWT 直接交给桌面端）。
  //   保留只为兼容**还没升级的旧客户端**；新客户端走 `loginWithClientToken`。
  //   旧客户端退役后整条删除。
  async loginViaCallback(input: LoginViaCallbackInput): Promise<DdnHubAccountSession> {
    const token = normalizeText(input.token);
    const state = normalizeText(input.state);

    if (!token) {
      throw new Error('回调缺少 token');
    }
    if (!state) {
      throw new Error('回调缺少 state');
    }

    return this.syncCredentialSession({
      baseUrl: DEFAULT_DDN_HUB_BASE_URL,
      authToken: token,
      credentialKind: 'session-jwt',
    });
  }

  /**
   * ⭐ plan 141 —— **客户端专用凭证**的登录入口（新协议）。
   *
   * 与 `loginViaCallback` 的差别只有一处、但至关重要：
   * **这张 token 是服务端专为这台桌面端签发的 `lims_` API 访问令牌**，
   * 不是网页端那张用户会话 JWT ⇒
   * · 两端生命周期解耦（网页端退出 / 过期 / 换 token，桌面端不受影响）；
   * · 服务端可**单独吊销**这一张（网页端那张照旧）；
   * · 令牌**绑 DAO** ⇒ 桌面端的余额 / 用量归因不会随网页端切组织而漂移。
   *
   * 校验路径与旧协议**共用** `syncCredentialSession`（同一份「凭证落盘前
   * 必须向服务端验活」的实现 ⇒ 不会出现两份校验口径）。
   */
  async loginWithClientToken(input: LoginWithClientTokenInput): Promise<DdnHubAccountSession> {
    const token = normalizeText(input.token);
    const state = normalizeText(input.state);

    if (!token) {
      throw new Error('回调缺少 token');
    }
    if (!state) {
      throw new Error('回调缺少 state');
    }

    return this.syncCredentialSession({
      baseUrl: DEFAULT_DDN_HUB_BASE_URL,
      authToken: token,
      credentialKind: 'api-token',
      tokenUuid: input.tokenUuid,
    });
  }

  /**
   * ⭐ plan 141 —— 账号服务回 401 时的**唯一降级入口**。
   *
   * 做什么：① 清掉会话（落盘 + 广播）⇒ 顶栏/账号面板立刻切回「未登录」；
   * ② 提示一次「登录已失效，请重新登录」。
   *
   * ⚠️ 为什么不放在各调用点：一次失效往往同时命中多个接口 ⇒ 各弹一次 = 轰炸；
   *   而清会话是**会话状态的写操作**，按 ADR-045 只能走 `persistSession`。
   *
   * ⚠️ **「有会话才算失效」**：从来没登录过的用户收到 401（没带凭证也一样 401）
   *   属于「未登录」，不属于「已失效」⇒ 不清会话、不提示（否则用户刚打开
   *   应用就被一句「登录已失效」糊脸）。
   */
  async handleAuthFailure(reason?: string): Promise<void> {
    const session = await this.getSession();
    if (!session) {
      return;
    }
    await this.clearSession();
    notifyAccountAuthFailure(reason);
  }

  async refreshSession(): Promise<DdnHubAccountSession> {
    const session = await this.getSession();
    if (!session || session.source !== 'credentials') {
      throw new Error('No credential-backed DDN Hub session found');
    }

    const baseUrl = normalizeBaseUrl(session.baseUrl) || DEFAULT_DDN_HUB_BASE_URL;
    const authToken = normalizeText(session.authToken);
    if (!authToken) {
      throw new Error('Stored DDN Hub session is missing auth token');
    }

    // ⭐ plan 141 —— 持有 `lims_` 令牌时，**自助轮换**（服务端认 `lims_` ⇒
    //   客户端可以拿自己的令牌换自己的新令牌）⇒ 桌面端不再依赖网页端续命。
    //   旧协议（会话 JWT）没有这条路径 ⇒ 走原来的「重新拉一遍会话信息」。
    const tokenUuid = normalizeText(session.tokenUuid);
    if (session.credentialKind === 'api-token' && tokenUuid) {
      const rotated = await rotateClientToken(tokenUuid, authToken);
      return this.syncCredentialSession({
        baseUrl,
        authToken: rotated.token,
        credentialKind: 'api-token',
        tokenUuid: rotated.tokenUuid ?? tokenUuid,
        refreshToken: session.refreshToken,
        username: session.username || session.displayName,
      });
    }

    return this.syncCredentialSession({
      baseUrl,
      authToken,
      refreshToken: session.refreshToken,
      username: session.username || session.displayName,
    });
  }

  async switchCurrentDao(daoId: string): Promise<DdnHubAccountSession> {
    const targetDaoId = normalizeText(daoId);
    if (!targetDaoId) {
      throw new Error('daoId is required');
    }

    const session = await this.getSession();
    if (!session || session.source !== 'credentials') {
      throw new Error('No credential-backed DDN Hub session found');
    }

    const baseUrl = normalizeBaseUrl(session.baseUrl) || DEFAULT_DDN_HUB_BASE_URL;
    const authToken = normalizeText(session.authToken);
    if (!authToken) {
      throw new Error('Stored DDN Hub session is missing auth token');
    }

    await requestDdnHub<Record<string, never>>({
      baseUrl,
      path: `/api/v1/daos/${encodeURIComponent(targetDaoId)}/switch`,
      method: 'POST',
      token: authToken,
      fallbackMessage: '切换亿检链组织失败',
    });

    return this.syncCredentialSession({
      baseUrl,
      authToken,
      refreshToken: session.refreshToken,
      username: session.username || session.displayName,
    });
  }

  private async syncCredentialSession(input: SyncCredentialSessionInput): Promise<DdnHubAccountSession> {
    const [sessionPayload, profilePayload, daoPayload] = await Promise.all([
      requestDdnHub<DdnHubSessionResponse>({
        baseUrl: input.baseUrl,
        path: '/api/v1/auth/session',
        token: input.authToken,
        fallbackMessage: '获取亿检链会话信息失败',
      }).catch(() => null),
      requestDdnHub<DdnHubProfileResponse>({
        baseUrl: input.baseUrl,
        path: '/api/v1/user/profile',
        token: input.authToken,
        fallbackMessage: '获取亿检链用户资料失败',
      }),
      requestDdnHub<DdnHubDaoListResponse>({
        baseUrl: input.baseUrl,
        path: '/api/v1/user/daos?page=1&pageSize=20',
        token: input.authToken,
        fallbackMessage: '获取亿检链组织列表失败',
      }).catch(() => null),
    ]);

    const nextSession = buildCredentialSession(input, sessionPayload, profilePayload, daoPayload);
    await persistSession(nextSession);
    return nextSession;
  }

  async clearSession(): Promise<void> {
    await persistSession(null);
  }
}

export const accountBridgeService = new AccountBridgeService();

/**
 * 当前 ddn-hub 会话的 Bearer token —— **凭证的唯一读取入口**（ADR-045）。
 *
 * ⚠️ 为什么必须有这个函数：桌面端凭证落在 Tauri `store.bin` 的
 * `auth_state.ddnHub.authToken`（`@tauri-apps/plugin-store`），
 * **不在 `localStorage`**。任何绕开 accountBridge 去别处读 token 的代码
 * 都会静默拿到空串 —— 表现是「请求发出去了、没带 Authorization」，
 * 服务端回 401，客户端再把它解释成「未登录」。
 * 这类失败不产生任何报错，是最难查的一类。
 *
 * 历史上 `getDdnHubAuthToken()` 有一个 `localStorage['ddnHubToken']` 回落，
 * 但**全仓从来没有一处写入过那个键** —— 是一条纯死路，4 个调用点里 4 个
 * 都踩了它（官方算力 3 处 + marketplace 开窗 1 处）。现已删除该回落。
 */
export async function getDdnHubSessionToken(): Promise<string> {
  try {
    const session = await accountBridgeService.getSession();
    return normalizeText(session?.authToken);
  } catch {
    return '';
  }
}

/**
 * 调 ddn-hub 业务接口的完整请求头。
 *
 * 除了 `Authorization`，还带上 `X-Dao-Id` —— **服务端 `appAuth` 的 DAO
 * 上下文优先级里它是第 1 位**（`currentDao` → `X-Dao-Id` 头 → query → body）。
 * 不带的话服务端走「智能初始化」，取 `created_at DESC` 的第一个 DAO：
 * 单 DAO 用户没差别，但多 DAO 用户看到的余额/用量会和实际消费的 DAO 错位。
 *
 * 与 `services/commercialization.ts` 用的是同一个约定，不是新发明。
 * 注册赠送额度是 `dao_id = NULL` 的全局额度，所以这不会让用户多扣/少扣钱，
 * 错的是 DAO 维度的归因 —— 但归因错了，以后做企业分账就会算错账。
 *
 * 凭证和 daoId 一次读出，避免两次读之间用户刚好切了 DAO。
 */
export async function getDdnHubAuthHeaders(): Promise<Record<string, string>> {
  try {
    const session = await accountBridgeService.getSession();
    const token = normalizeText(session?.authToken);
    if (!token) return {};
    return {
      Authorization: `Bearer ${token}`,
      ...(session?.daoId ? { 'X-Dao-Id': String(session.daoId) } : {}),
    };
  } catch {
    return {};
  }
}