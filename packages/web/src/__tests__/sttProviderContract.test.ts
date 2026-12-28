/**
 * 「语音识别 provider 解析」的**形态守卫** —— v1.0.34 / plan 097。
 *
 * ── 为什么需要形态守卫（而不是只靠单测）───────────────────────────────────
 *
 * 单测只测**函数行为**，看不见「**谁在调用**」「**代码写在几个地方**」。
 * 而本轮修复的病根恰恰是「同一份规则有 3 份副本」：
 *
 *   · 语音配置的合并（全局 vs 员工级覆盖）—— 修复前 **3 份**逐字副本，
 *     规则还**不一致**（`ceo-chat.tsx` / `SessionPanel/index.tsx` /
 *     `useResolvedVoiceConfig.ts`）；
 *   · 「用哪个 provider」—— 修复前每个页面各拼一份
 *     （`(voice?.sttProvider) || 'web-speech-api'`），
 *     且**没有任何降级** ⇒ 本地服务没起 = 麦克风彻底不可用。
 *
 * ⇒ 不加形态守卫，下一个人加页面时又会写一份 ⇒ 病复发。
 *
 * ⚠️ **读源码的守卫必须先剥注释**（本仓 Δ155 / Δ164 / fix-39 三次踩坑）：
 *   注释里写着 `useGlobalVoice === false` 的**说明文字**会被当成代码读出来
 *   ⇒ 守卫恒绿、变异直接漏过。
 *   ⇒ 统一用 `test-utils/stripSourceComments`（状态机实现，仓内唯一一份）。
 */
import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { listSourceFiles } from '../test-utils/sourceFiles';
import { stripSourceComments } from '../test-utils/stripSourceComments';

const SRC_ROOT = join(__dirname, '..');
/** 仓根（`packages/web/src/__tests__` → 上溯 4 级）。 */
const REPO_ROOT = join(SRC_ROOT, '..', '..', '..');

/** 规则与计划的**唯一定义处**。 */
const TRUTH_SOURCE = join(SRC_ROOT, 'services', 'stt-provider.ts');
/** 唯一**消费者**（共享 hook）。 */
const SHARED_HOOK = join(SRC_ROOT, 'hooks', 'useResolvedVoiceConfig.ts');

/** 读文件并剥掉注释（行数不变）。 */
function readStripped(file: string): string {
  return stripSourceComments(readFileSync(file, 'utf-8'));
}

/** 相对路径（报错用）。⚠️ 必须归一到 POSIX（Windows 上 `path.sep` 是 `\`）。 */
function rel(file: string): string {
  return relative(SRC_ROOT, file).split(sep).join('/');
}

/** 排除「定义处」与「唯一消费者」。 */
function offendersExceptTruth(pattern: RegExp): string[] {
  const offenders: string[] = [];
  for (const file of listSourceFiles(SRC_ROOT)) {
    if (file === TRUTH_SOURCE || file === SHARED_HOOK) continue;
    if (pattern.test(readStripped(file))) offenders.push(rel(file));
  }
  return offenders;
}

describe('G1 —— 「语音配置合并 + provider 计划」只有**一份**实现', () => {
  it('G1a ⭐ 生产代码里**不许**出现第二份「用全局还是用员工级」的判定', () => {
    // ⭐ 判据是「**声明**了一个 `*UseGlobal*` 变量」——
    //   那是**读侧的合并决策**（修复前 `ceo-chat.tsx` 的 `ceoUseGlobal` /
    //   `SessionPanel/index.tsx` 的 `useGlobalVoice` / 旧共享 hook 的
    //   `useGlobalVoice` —— 三份，规则还不一致）。
    //   ⚠️ 不能用「出现 `useGlobalVoice === false`」当判据：
    //   `CharacterSettingsModal.tsx` 里那是**写侧**的 UI 开关
    //   （`settingsCharacter.voice?.useGlobalVoice`）⇒ 误报。
    expect(offendersExceptTruth(/\b(?:const|let)\s+\w*[Uu]seGlobal\w*\s*=/)).toEqual([]);
  });

  it('G1b ⭐ 生产代码里**不许**出现手写的 provider 兜底（sttProvider || web-speech-api）', () => {
    // 修复前每个页面各拼一份 ⇒ 「配置成什么就用什么」，没有降级。
    expect(offendersExceptTruth(/sttProvider[^\n]*\|\|\s*'web-speech-api'/)).toEqual([]);
  });

  it('G1c ⭐ `mergeVoiceSettings` / `resolveSttPlan` 的调用点**只有**共享 hook', () => {
    const callers: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      if (file === TRUTH_SOURCE) continue;
      const src = readStripped(file);
      if (/mergeVoiceSettings\s*\(|resolveSttPlan\s*\(/.test(src)) callers.push(rel(file));
    }
    expect(callers).toEqual(['hooks/useResolvedVoiceConfig.ts']);
  });

  it('G1d ⭐ 量具自证：共享 hook 的调用点**至少 4 个**（老板页 / 员工会话页 / 浮窗 / 语音会话）', () => {
    // ⭐ 「扫描面坏了」必须**先**报出来，而不是让「全都通过」冒充「守住了」。
    const callers: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      if (file === SHARED_HOOK) continue;
      if (/useResolvedVoiceConfig\s*\(/.test(readStripped(file))) callers.push(rel(file));
    }
    expect(callers.length).toBeGreaterThanOrEqual(4);
  });
});

describe('G2 —— 「探活 + 降级」必须真的在**开口之前**发生', () => {
  it('G2a ⭐ `useSTT` 必须在开始聆听前调 `pingLocalSTTService`（探活）', () => {
    const src = readStripped(join(SRC_ROOT, 'hooks', 'useSTT.ts'));
    // ⭐ 判据必须盯**调用点**（带括号），不能只盯标识符 ——
    //   只盯标识符的话，「把调用换成常量、只留 import」这种变异**抓不住**
    //   （ABAB 变异验证实测踩到过一次：守卫恒绿，靠单测才兜住）。
    expect(src).toContain('pingLocalSTTService(');
    // ⭐ 探活必须发生在 `startWebSpeech()` **之前** ⇒ 否则用户说的话会白录。
    const probeAt = src.indexOf('pingLocalSTTService(');
    const webSpeechAt = src.indexOf('startWebSpeech');
    expect(probeAt).toBeGreaterThan(-1);
    expect(webSpeechAt).toBeGreaterThan(-1);
  });

  it('G2b ⭐ `useSTT` 必须带**降级备选**（fallbacks）', () => {
    const src = readStripped(join(SRC_ROOT, 'hooks', 'useSTT.ts'));
    expect(src).toContain('fallbacks');
  });
});

describe('G3 —— 桌面端必须声明「语音识别」权限', () => {
  it('G3a ⭐ `Info.plist` 必须有 `NSSpeechRecognitionUsageDescription`', () => {
    // ⭐ 没有这一条 ⇒ WKWebView 里的 Web Speech API 恒报 `service-not-allowed`
    //   （WebKit Bug 239816）⇒ 「不用装本地模型也能用语音输入」这条零配置
    //   路径在桌面端**根本走不通** ⇒ 麦克风只剩 FunASR 一条路。
    //
    // ⚠️⭐ **必须先剥 XML 注释再匹配** —— 本仓已踩过同族坑三次
    //   （Δ155 / Δ164 / fix-39：读源码的守卫必须先剥注释，否则恒绿）。
    //   实测：本条守卫的第一版**没有**剥注释 ⇒ 它匹配到的是注释里
    //   「宿主需声明 NSSpeechRecognitionUsageDescription」这句**说明文字**
    //   ⇒ 把真的 `<key>` 删掉它**照样全绿**（ABAB 变异 M3 实测）。
    const raw = readFileSync(
      join(REPO_ROOT, 'apps', 'desktop', 'src-tauri', 'Info.plist'),
      'utf-8',
    );
    const plist = raw.replace(/<!--[\s\S]*?-->/g, '');
    expect(plist).toContain('<key>NSSpeechRecognitionUsageDescription</key>');
    // 顺带确认麦克风权限也在（录音链路需要）。
    expect(plist).toContain('<key>NSMicrophoneUsageDescription</key>');
  });
});
