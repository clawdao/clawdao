/**
 * services/voice/omniHandoff.ts —— 全双工语音「需要办事 ⇒ 转交 CEO」的判定与转交文案。
 *
 * ## 背景（plan 197 §32，用户 2026-12-26 拍板）
 *
 * 「日常应答用全双工，识别到需要办事时转交 CEO」。全双工通道里的 MiniCPM-o
 * 是一个**只会说话的模型**：没有工具、不进 Pi 会话、没有 CEO 的知识与记忆。
 *
 * ## 为什么只能看「模型的回复」
 *
 * 全双工下行事件只有模型自己的 `text` / `audio`，**没有用户说话的转写**；
 * 本地通道又禁止传 `system_prompt`（传过之后服务端只回 `listen`，见 §22.2）。
 * 所以拿不到用户原话，也没有可靠办法让模型自己打「转交」标记。
 *
 * 这里退而求其次：模型被要求办事时，通常会明确表示「做不到」。在一轮回复**说完**时
 * 判断这句话像不像「做不到」，像就转交 CEO，并让 CEO **先向用户复述确认再执行**
 * （因为 CEO 拿到的只是模型的回绝，不是用户原话）。
 *
 * ⚠️ 这是启发式：模型如果不懂装懂、编造一个答案，这里识别不出来，不会转交。
 */

/** 「做不到」类回复的最大引用长度（转交文案里只引用开头）。 */
const MAX_QUOTED_REPLY = 200;

/** 做不到 + 紧跟的对象（中间允许少量语气词，不允许句读 —— 避免跨句误配）。 */
const INABILITY_THEN_ACTION = new RegExp(
  '(无法|不能|没法|没办法|没能力|做不到|无权|没有权限|不能够|不支持)' +
    '[^，。！？；,.!?;\\n]{0,10}' +
    '(帮|替|为你|为您|直接|访问|打开|执行|查询|操作|获取|调用|连接|发送|创建|删除|修改|查看|提供|实时|联网|上网|工具|权限|读取|写入|控制)',
);

/** 「没有联网 / 实时能力」类的能力缺失自述。 */
const MISSING_ABILITY = new RegExp(
  '(没有|不具备|不支持)[^，。！？；,.!?;\\n]{0,6}(联网|上网|互联网|网络|实时|工具|权限|执行能力)',
);

/** 让用户「自己去某处操作」的指引 —— 说明这件事它办不了。 */
const DO_IT_YOURSELF = new RegExp(
  '(建议|请)你(自己|手动|去|在)[^。！？!]{0,12}(设置|页面|应用|打开|操作|使用)',
);

const EN_INABILITY = /\b(I\s+(can(?:not|'t)|cannot|am unable to|do not have (access to|the ability to)|don't have (access to|the ability to)))\b/i;

/**
 * 这一轮回复是否表示「这件事我办不了」，应当转交 CEO。
 * 在回复**说完后**调用（不在句中判断：句中容易把「我不能确定…」这类半句误判）。
 */
export function needsCeoHandoff(reply: string): boolean {
  const text = reply.trim();
  if (text.length < 2) return false;
  return (
    INABILITY_THEN_ACTION.test(text) ||
    MISSING_ABILITY.test(text) ||
    DO_IT_YOURSELF.test(text) ||
    EN_INABILITY.test(text)
  );
}

/**
 * 转交给 CEO 的消息（作为用户消息发出，进会话历史）。
 *
 * ⭐ CEO 拿到的不是用户原话，而是模型的回绝 ⇒ 明确要求它**先复述确认再执行**：
 *   避免用户只是随口一问，CEO 却根据一句推测出来的需求直接动手。
 */
export function buildCeoHandoffMessage(reply: string): string {
  const quoted =
    reply.trim().length > MAX_QUOTED_REPLY
      ? `${reply.trim().slice(0, MAX_QUOTED_REPLY)}…`
      : reply.trim();
  return (
    '【语音转交】我刚才在和语音助手说话时提到了需要办理的事，它回复说办不了，原话是：' +
    `「${quoted}」。\n` +
    '请据此判断我想办的事：先向我复述确认，我确认后再执行；判断不出来就直接问我。'
  );
}
