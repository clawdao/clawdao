/**
 * CharacterCard ↔ Employee mapping utilities.
 *
 * Bridges v1 CharacterCard (settingsSlice) and v2 Employee (employee.slice)
 * so CharacterPanel can use Employee as its data source without a full rewrite.
 */

import type { CharacterCard } from './character';
import type { Employee, CreateEmployeeInput, UpdateEmployeeInput, IMChannel, ApplicationConfig } from '@clawdao/shared-types';
import { normalizeAvatarType } from '@clawdao/shared-types';
// ⭐ v1.0.33 / fix-52 —— binding 的唯一转换层（entry id ⇄ wire id）。
import { bindingToWire } from './llm/employeeBinding';
import type { ModelEntry } from './llm/catalog';

/**
 * Convert an Employee (from employee.slice) into a CharacterCard
 * so the rest of CharacterPanel's UI code can work unchanged.
 */
export function employeeToCharacterCard(emp: Employee): CharacterCard {
  // ⭐⭐ v1.0.33 / fix-52 —— **列是唯一真值，快照只做旧数据兜底**。
  //
  // 旧实现把 `provider` 由列派生、却把 `...emp.extensions` 放在**后面**
  // ⇒ 快照整段覆盖列（真机：列是 deepseek，界面/聊天却是 kimi）。
  // 现在：
  //   ① 列非空 ⇒ 只用列（+ 快照里的 chatParams / 温度兜底）；
  //   ② 列全空 ⇒ 才回头看一次快照（v1.0.33 之前的老员工），
  //      并且由 UI 标注「来自旧版本快照」；
  //   ③ 两者都没有 ⇒ undefined。
  const ext = (emp.extensions ?? {}) as {
    modules?: CharacterCard['modules'];
    memory?: CharacterCard['memory'];
    voice?: CharacterCard['voice'];
    provider?: CharacterCard['provider'];
    data?: CharacterCard['data'];
    realAvatar?: CharacterCard['realAvatar'];
  } & Record<string, unknown>;
  const snapshotProvider = ext.provider as CharacterCard['provider'] | undefined;
  const hasColumnBinding = !!(emp.modelProvider || emp.modelName);
  const derivedProvider: CharacterCard['provider'] | undefined = hasColumnBinding
    ? {
        // ⚠️ 这里保留**库里的原始引用**（可能是 entry id / wire id）：
        //   回显时由 UI 用 `providerMatchesEntry` 解析，写回时由
        //   `bindingToWire` 归一成 wire id ⇒ 这里不做第二次转换。
        engineId: emp.modelProvider || undefined,
        model: emp.modelName || undefined,
        temperature: emp.temperature ?? snapshotProvider?.temperature,
        maxTokens: emp.maxTokens ?? snapshotProvider?.maxTokens,
        chatParams: snapshotProvider?.chatParams,
      }
    : snapshotProvider?.engineId || snapshotProvider?.model
      // ③ 仅旧数据：列空但快照有 binding（一次性兼容）
      ? { ...snapshotProvider }
      : emp.temperature != null || emp.maxTokens != null
        ? { temperature: emp.temperature ?? undefined, maxTokens: emp.maxTokens ?? undefined }
        : undefined;

  return {
    id: emp.id,
    name: emp.name,
    title: emp.title || undefined,
    role: emp.role || undefined,
    department: emp.department || undefined,
    capabilities: emp.capabilities || undefined,
    description: emp.description || undefined,
    systemPrompt: emp.systemPrompt || 'You are a helpful assistant.',
    // v1.0.33 / plan 052 D-4：已安装应用关联（不读则 UI 永远显示空）
    appLinks: emp.appLinks ?? [],

    avatarUrl: emp.avatarModelUrl || undefined,
    voiceId: emp.voiceId || undefined,
    personality: emp.personality || undefined,
    tags: emp.tags || undefined,
    bio: emp.bio || undefined,
    greeting: emp.greeting || undefined,
    exampleDialogs: emp.exampleDialogs || undefined,
    firstMessage: emp.firstMessage || undefined,
    creatorNotes: emp.creatorNotes || undefined,
    // v1.0.33：分类 / 图标 / 颜色的**读侧**。此前 CharacterCard 侧既没声明
    // 也没映射 ⇒ 弹窗里「类别」下拉永远回落到默认值，改了也不落库。
    category: emp.category || undefined,
    icon: emp.icon || undefined,
    color: emp.color || undefined,
    createdAt: emp.createdAt,
    updatedAt: emp.updatedAt,

    // Avatar
    // v1.0.33 B-6：兜底标记与工具权限必须往返，否则 UI 显示的永远是默认值
    isFallback: emp.isFallback ?? false,
    toolAccess: emp.toolAccess ?? 'readwrite',

    avatarType: (emp.avatarType as CharacterCard['avatarType']) || undefined,
    avatarModelUrl: emp.avatarModelUrl || undefined,
    avatarModelFilePath: emp.avatarModelFilePath || undefined,
    avatarParams: emp.avatarParams as any || undefined,

    // Agent binding
    agentId: emp.agentId || undefined,

    // Voice config
    voice: emp.voiceProvider || emp.sttProvider
      ? {
          sttProvider: emp.sttProvider || undefined,
          ttsProvider: emp.voiceProvider || undefined,
          ttsVoice: emp.voiceId || undefined,
          ttsSpeed: emp.ttsSpeed ?? undefined,
          ttsPitch: emp.ttsPitch ?? undefined,
        }
      : undefined,

    // IM Channels (from Employee.channels, with fallback to extensions)
    channels: emp.channels?.length ? emp.channels : migrateOldModulesToChannels(emp.extensions?.modules as Record<string, unknown> | undefined),

    // Applications (from extensions, with migration from old modules)
    applications: (emp.extensions as Record<string, unknown> | undefined)?.applications as ApplicationConfig[] | undefined
      || migrateOldModulesToApplications(emp.extensions?.modules as Record<string, unknown> | undefined),

    // Restored from extensions JSON blob (v1 CharacterCard fields)
    ...ext,
    // ⭐⚠️ 必须放在 spread **之后**：快照里的 provider 绝不允许覆盖列。
    provider: derivedProvider,
  };
}

/**
 * Migrate old module booleans (discord, twitter) to IMChannel array.
 * Used for backward compatibility when loading legacy employee data.
 */
function migrateOldModulesToChannels(
  modules: Record<string, unknown> | undefined
): IMChannel[] {
  const channels: IMChannel[] = [];
  if (!modules) return channels;

  if (modules.discord === true && !channels.some((c) => c.type === 'discord')) {
    channels.push({
      type: 'discord',
      enabled: true,
      token: (modules.discordToken as string) || undefined,
      channelId: (modules.discordChannel as string) || undefined,
      autoReply: (modules.discordAutoReply as boolean) ?? true,
    });
  }

  if (modules.twitter === true && !channels.some((c) => c.type === 'twitter')) {
    channels.push({
      type: 'twitter',
      enabled: true,
      token: (modules.twitterApiKey as string) || undefined,
      username: (modules.twitterUsername as string) || undefined,
      autoPost: (modules.twitterAutoPost as boolean) ?? false,
    });
  }

  return channels;
}

/**
 * Migrate old module booleans (minecraft, factorio) to ApplicationConfig array.
 * Used for backward compatibility when loading legacy employee data.
 */
function migrateOldModulesToApplications(
  modules: Record<string, unknown> | undefined
): ApplicationConfig[] {
  const applications: ApplicationConfig[] = [];
  if (!modules) return applications;

  if (modules.minecraft === true && !applications.some((a) => a.type === 'minecraft')) {
    applications.push({
      type: 'minecraft',
      category: 'game',
      enabled: true,
      server: (modules.minecraftServer as string) || undefined,
      username: (modules.minecraftUsername as string) || undefined,
    });
  }

  if (modules.factorio === true && !applications.some((a) => a.type === 'factorio')) {
    applications.push({
      type: 'factorio',
      category: 'game',
      enabled: true,
      server: (modules.factorioServer as string) || undefined,
      username: (modules.factorioUsername as string) || undefined,
    });
  }

  return applications;
}

/**
 * Convert a CharacterCard into a CreateEmployeeInput.
 * Flat fields go to Employee fields; complex/nested fields
 * are serialized into the `extensions` JSON blob.
 */
export function characterCardToCreateInput(
  card: CharacterCard,
  orgId: string,
  /**
   * ⭐ fix-52 —— 模型目录。传入时把 `engineId`（条目 id / wire id / 显示名）
   * 归一成 **wire provider id** 再落库；不传则保持旧行为（由 sidecar 的
   * 别名表兜底）。设置页永远传。
   */
  entries?: ModelEntry[],
): CreateEmployeeInput {
  const wireBinding = bindingToWire(card.provider, entries);
  return {
    name: card.name,
    title: card.title || card.description || '',
    role: card.role || 'member',
    department: card.department || '',
    orgId,
    avatarType: normalizeAvatarType(card.avatarType),
    avatarModelUrl: card.avatarModelUrl || undefined,
    avatarModelFilePath: card.avatarModelFilePath || undefined,
    avatarParams: card.avatarParams as Record<string, unknown> | undefined,
    voiceProvider: card.voice?.ttsProvider || undefined,
    voiceId: card.voice?.ttsVoice || undefined,
    ttsSpeed: card.voice?.ttsSpeed ?? undefined,
    ttsPitch: card.voice?.ttsPitch ?? undefined,
    sttProvider: card.voice?.sttProvider || undefined,
    // ⭐ fix-52：wire id + 具体模型（引擎有值就一定有模型）。
    //   ⚠️ 「跟随 CEO」必须写**空串** —— sidecar 的 `update_employee` 对
    //   undefined/null 的语义是「保留旧值」，传 undefined 根本清不掉。
    modelProvider: wireBinding?.providerId ?? card.provider?.engineId ?? '',
    modelName: wireBinding?.modelName ?? card.provider?.model ?? '',
    agentId: card.agentId || undefined,
    systemPrompt: card.systemPrompt || '',
    personality: card.personality || undefined,
    knowledgeBaseIds: [],
    stageId: '',
    channels: card.channels || [],
    bio: card.bio || '',
    greeting: card.greeting || '',
    description: card.description || '',
    tags: card.tags || undefined,
    // v1.0.33：分类 / 图标 / 颜色的**写侧**（create）。漏掉 ⇒ 建出来就是默认值。
    category: card.category || undefined,
    icon: card.icon || undefined,
    color: card.color || undefined,
    exampleDialogs: card.exampleDialogs || '',
    firstMessage: card.firstMessage || '',
    creatorNotes: card.creatorNotes || '',
    capabilities: card.capabilities || [],
    // ── v1.0.33 / plan 052 B-6：兜底标记与工具权限**正常透传** ──
    //
    // ⚠️ 决策反转记录（2026-10-11）：
    //   第一版这里刻意不传，理由是「它们是员工实体属性、不该由角色卡改」。
    //   但实施 UI 时发现**用户确实需要在这里改这两个字段**（它们是
    //   plan 053 三层兜底的 L2 判据），不传 ⇒ 用户改了保存不生效，
    //   而 Rust 的 `update_employee` 是全字段覆盖 ⇒ 表现成「UI 显示变了、
    //   存下去没了」，比不提供入口更难排查。
    //
    // ⇒ 现在 CharacterCard 已显式声明这两个字段并正常往返；
    //   Rust 侧仍保留 `.or(existing.*)` 作为「没传时保留旧值」的兜底，
    //   防止其他调用方（如只提交部分字段的快捷编辑）误清。
    isFallback: card.isFallback ?? false,
    toolAccess: card.toolAccess ?? 'readwrite',
    // v1.0.33 D-4：不写则 Rust 全字段覆盖会把关联清空
    appLinks: card.appLinks ?? [],
    temperature: card.provider?.temperature ?? undefined,
    maxTokens: card.provider?.maxTokens ?? undefined,
    // Store everything else (modules, memory, scene, etc.) in extensions
    extensions: {
      modules: card.modules,
      memory: card.memory,
      voice: card.voice,
      // ⭐ fix-52：binding 两键**不再写快照**（只留温度/参数等 UI 偏好），
      //   否则下次读侧又会被旧快照骗一次。
      provider: card.provider
        ? { ...card.provider, engineId: undefined, model: undefined }
        : undefined,
      data: card.data,
      realAvatar: card.realAvatar,
      applications: card.applications,
    } as Record<string, unknown>,
  };
}

/**
 * Build an UpdateEmployeeInput that only includes changed fields.
 */
export function characterCardToUpdateInput(
  card: CharacterCard,
  _currentOrgId?: string,
  /** ⭐ fix-52 —— 同 create：设置页传 `state.model.entries`。 */
  entries?: ModelEntry[],
): UpdateEmployeeInput {
  const wireBinding = bindingToWire(card.provider, entries);
  return {
    id: card.id,
    name: card.name,
    title: card.title || card.description,
    role: card.role || undefined,
    department: card.department || undefined,
    avatarType: normalizeAvatarType(card.avatarType),
    avatarModelUrl: card.avatarModelUrl || undefined,
    avatarModelFilePath: card.avatarModelFilePath || undefined,
    avatarParams: card.avatarParams as Record<string, unknown> | undefined,
    voiceProvider: card.voice?.ttsProvider || undefined,
    voiceId: card.voice?.ttsVoice || undefined,
    ttsSpeed: card.voice?.ttsSpeed ?? undefined,
    ttsPitch: card.voice?.ttsPitch ?? undefined,
    sttProvider: card.voice?.sttProvider || undefined,
    // ⭐ fix-52：wire id + 具体模型。悬空引用**保留原值**（不静默清空，
    //   用户还能看到并修）；可执行性由「pin 失败要响」保证。
    //   ⚠️ 「跟随 CEO」= 两列写**空串**（undefined 会被 `keep` 当成「不改」）。
    modelProvider: wireBinding?.providerId ?? card.provider?.engineId ?? '',
    modelName: wireBinding?.modelName ?? card.provider?.model ?? '',
    agentId: card.agentId || undefined,
    systemPrompt: card.systemPrompt,
    personality: card.personality || undefined,
    bio: card.bio || undefined,
    greeting: card.greeting || undefined,
    description: card.description || undefined,
    tags: card.tags || undefined,
    exampleDialogs: card.exampleDialogs || undefined,
    firstMessage: card.firstMessage || undefined,
    creatorNotes: card.creatorNotes || undefined,
    capabilities: card.capabilities || [],
    // v1.0.33：分类 / 图标 / 颜色的**写侧**（update）。与 isFallback 同理 ——
    // update_employee 是全字段覆盖，这里不传 ⇒ 该列被写 NULL ⇒ 改完保存静默丢失。
    category: card.category || undefined,
    icon: card.icon || undefined,
    color: card.color || undefined,
    // v1.0.33 / plan 052 B-6：与 Create 侧对称。
    // ⚠️ 必须传 —— Rust 的 update_employee 是**全字段覆盖**，
    //   这里不传 ⇒ 该列被写 NULL ⇒ 用户在 UI 改完保存，兜底标记静默消失。
    isFallback: card.isFallback ?? false,
    toolAccess: card.toolAccess ?? 'readwrite',
    // v1.0.33 D-4：Create 侧同样要带，否则新建员工丢应用关联
    appLinks: card.appLinks ?? [],
    temperature: card.provider?.temperature ?? undefined,
    maxTokens: card.provider?.maxTokens ?? undefined,
    channels: card.channels || undefined,
    extensions: {
      modules: card.modules,
      memory: card.memory,
      voice: card.voice,
      // ⭐ fix-52：binding 两键**不再写快照**（只留温度/参数等 UI 偏好），
      //   否则下次读侧又会被旧快照骗一次。
      provider: card.provider
        ? { ...card.provider, engineId: undefined, model: undefined }
        : undefined,
      data: card.data,
      realAvatar: card.realAvatar,
      applications: card.applications,
    } as Record<string, unknown>,
  };
}
