/**
 * stage/hooks/__tests__/omniStageWiring.test.ts —— plan 197 A4「全双工 × 舞台接线」的
 * **接线守卫**（源码级，剥注释后匹配）。
 *
 * 为什么是源码级：接点分散在 4 个文件、跨 React 子树（hook → 传输层 → 桥 → 舞台 → 组件），
 * 任何一处断开都会退化成「用户说话舞台无反应」或「静默降级」这类**看不见**的故障
 * （与 voiceTurnCeoWiring.test.ts 同款理由）。
 *
 * | 守卫 | 接点 | 断了会怎样 |
 * |---|---|---|
 * | W1 | 下行音频 → 桥（`feedAudio`，24 kHz） | 口型断粮，跌回「只有声音没有形象」 |
 * | W2 | `interrupt()` 静音口径与扬声器一致 | 被打断的旧声音又长在嘴上 |
 * | W3 | 阶段信号（speaking / 聆听）→ 桥 | 图片形象不说话 / 说完不停 |
 * | W4 | 生命周期 begin/end 跟会话 | 舞台一直停在接管态 / 会话结束仍在降级提示 |
 * | W5 | 舞台挂 `StagePanel`（**唯一**口型渲染实现，孤儿组件终于有宿主） | A4 无出口 |
 * | W6 | 不可达 ⇒ 显式降级（提示 + 图片形象 SPEAKING + 字幕） | 静默降级 = 用户以为坏了 |
 * | W7 | 途中掉线（push 失败）也上报降级 | 掉线后舞台僵住不说原因 |
 */
import { describe, expect, test } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const WEB_ROOT = resolve(__dirname, '../../../..');

function readStripped(rel: string): string {
  return stripComments(readFileSync(resolve(WEB_ROOT, 'src', rel), 'utf-8'));
}

const omniDuplex = readStripped('services/voice/omniDuplex.ts');
const bridge = readStripped('services/voice/omniStageBridge.ts');
const hook = readStripped('hooks/useOmniDuplex.ts');
const spotlight = readStripped('stage/components/spotlight-area.tsx');
const stagePanel = readStripped('components/StagePanel/index.tsx');
const ceoChat = readStripped('stage/components/ceo-chat.tsx');

describe('W1 — 下行音频喂给舞台桥（同一块数据，24 kHz）', () => {
  test('omniDuplex 的 audio 分支把解码后的 PCM 交给桥', () => {
    expect(omniDuplex).toContain("from './omniStageBridge'");
    expect(omniDuplex).toMatch(
      /omniStageBridge\.feedAudio\(pcm,\s*OMNI_OUTPUT_SAMPLE_RATE\)/,
    );
  });

  test('喂桥排在解码之后（不是喂 base64 / 不是喂未解码的原始串）', () => {
    const audioBranch = omniDuplex.slice(omniDuplex.indexOf("if (event.kind === 'audio'"));
    expect(audioBranch).toMatch(/base64ToFloat32\(event\.audio\)/);
    expect(audioBranch.indexOf('player?.enqueue(pcm)')).toBeGreaterThan(-1);
    expect(audioBranch.indexOf('omniStageBridge.feedAudio')).toBeGreaterThan(
      audioBranch.indexOf('player?.enqueue(pcm)'),
    );
  });

  test('舞台失败不许打断语音：feedAudio 有独立 try/catch，且状态仍进 speaking', () => {
    const audioBranch = omniDuplex.slice(omniDuplex.indexOf("if (event.kind === 'audio'"));
    expect(audioBranch).toMatch(/try\s*\{\s*omniStageBridge\.feedAudio[\s\S]{0,200}?\}\s*catch/);
    expect(audioBranch).toMatch(/setState\('speaking'\)/);
  });
});

describe('W2 — 静音口径与扬声器一致（打断后迟到音频不喂口型）', () => {
  test('静音门控在 feedAudio 之前（同一条 return 链）', () => {
    const audioBranch = omniDuplex.slice(omniDuplex.indexOf("if (event.kind === 'audio'"));
    const muteIdx = audioBranch.indexOf('if (rid && rid === mutedResponseId) return;');
    const windowIdx = audioBranch.indexOf('if (!rid && Date.now() < muteUntilTs) return;');
    const feedIdx = audioBranch.indexOf('omniStageBridge.feedAudio');
    expect(muteIdx).toBeGreaterThan(-1);
    expect(windowIdx).toBeGreaterThan(-1);
    expect(feedIdx).toBeGreaterThan(muteIdx);
    expect(feedIdx).toBeGreaterThan(windowIdx);
  });
});

describe('W3 — 阶段信号驱动舞台动效', () => {
  test('setState 里按阶段 setSpeaking', () => {
    expect(omniDuplex).toMatch(/omniStageBridge\.setSpeaking\(next === 'speaking'\)/);
  });

  test('舞台用 speaking 覆盖图片形象的状态（降级链路才有动效）', () => {
    expect(spotlight).toMatch(/useOmniStage\(\)/);
    expect(spotlight).toMatch(/omniStage\.speaking[\s\S]{0,120}?'SPEAKING'/);
    expect(spotlight).toMatch(/renderEmployeeStage\(activeEmployee,\s*resolvedModelUrl,\s*stageTurn\)/);
  });
});

describe('W4 — 生命周期 begin/end 跟会话同生共死', () => {
  test('start 成功路径调 begin，stop 调 end', () => {
    expect(omniDuplex).toMatch(/closed = false;[\s\S]{0,200}?omniStageBridge\.begin\(\)/);
    const stopBody = omniDuplex.slice(omniDuplex.indexOf('stop(): void {'));
    expect(stopBody).toMatch(/omniStageBridge\.end\(\)/);
  });

  test('桥：end() 回到未接管态，且迟到的探测结果作废', () => {
    expect(bridge).toMatch(/sessionGen \+= 1/);
    expect(bridge).toMatch(/gen !== sessionGen/);
  });

  // plan 197 §35.4 #5 / §36：`begin()` 只在会话层 `start()` 里调，hook 从不直接接管舞台；
  // 预热等待与 `omni_voice_start` 都排在会话对象创建之前 ⇒ 它们的失败分支不会让舞台
  // 停在接管态（无需 end()）；会话对象赋值后再出错 ⇒ catch 走 hook 自己的 stop()
  // （会话层 stop → end()，见上）。
  test('hook 从不直接 begin()；omni_voice_start 失败分支在创建会话之前 return（桥未被接管）', () => {
    expect(hook).not.toMatch(/omniStageBridge\.begin\(/);
    const failIdx = hook.indexOf('if (!probe.wsUrl)');
    const createIdx = hook.indexOf('createOmniDuplexSession(probe.wsUrl');
    expect(failIdx).toBeGreaterThan(-1);
    expect(createIdx).toBeGreaterThan(failIdx);
    const failBranch = hook.slice(failIdx, createIdx);
    expect(failBranch).toMatch(/return false;/);
    expect(failBranch).not.toContain('sessionRef.current =');
    // 预热等待也在创建会话之前（否则预热失败时桥可能已被接管）
    expect(hook.indexOf('ensurePrewarmed(),')).toBeGreaterThan(-1);
    expect(hook.indexOf('ensurePrewarmed(),')).toBeLessThan(createIdx);
  });

  test('hook：会话对象赋值后立刻 start()，出错走 hook 的 stop()（会话层 stop → end()）', () => {
    expect(hook).toMatch(/sessionRef\.current = session;\s*await session\.start\(\);/);
    expect(hook).toMatch(/catch \(e\) \{[\s\S]{0,200}?\n\s+stop\(\);/);
  });
});

describe('W5 — 舞台挂 StagePanel：唯一口型渲染实现，不再是孤儿', () => {
  test('spotlight-area 在 live 态挂 StagePanel 并喂流 + 采样率', () => {
    expect(spotlight).toContain("import { StagePanel } from '../../components/StagePanel'");
    expect(spotlight).toMatch(/<StagePanel[\s\S]{0,400}?audioStream=\{omniStageBridge\.getAudioStream\(\)\}/);
    expect(spotlight).toMatch(/<StagePanel[\s\S]{0,400}?sampleRate=\{OMNI_OUTPUT_SAMPLE_RATE\}/);
    expect(spotlight).toMatch(/<StagePanel[\s\S]{0,400}?sessionId=\{omniStage\.sessionId/);
  });

  test('StagePanel 把采样率透传给 stagePushAudio（24k 下行不是 16k）', () => {
    expect(stagePanel).toMatch(/stagePushAudio\(sessionId,\s*pcmInt16ToBase64\(value\.pcm\),\s*sampleRate\)/);
  });

  test('StagePanel 在 src 下确有宿主（不再孤儿）', () => {
    const refs = collectSourceFiles(resolve(WEB_ROOT, 'src')).filter((f) =>
      !f.endsWith('components/StagePanel/index.tsx'),
    );
    const hosts = refs.filter((f) => readFileSync(f, 'utf-8').includes("components/StagePanel"));
    expect(hosts.length).toBeGreaterThan(0);
    expect(hosts.some((f) => f.endsWith('spotlight-area.tsx'))).toBe(true);
  });

  test('没有第二个口型实现：舞台自己不经手 stagePushAudio / createImageBitmap', () => {
    expect(spotlight).not.toContain('stagePushAudio');
    expect(spotlight).not.toContain('createImageBitmap');
  });
});

describe('W6 — 不可达 ⇒ 显式降级（不静默）', () => {
  test('桥：probe 不可达 / 抛错都写 notice 且带「已降级」口径', () => {
    expect(bridge).toMatch(/notice: `\$\{reason\} ⇒ 已降级为图片形象动效 \+ 字幕`/);
    expect(bridge).toMatch(/info\?\.reachable/);
  });

  test('舞台渲染降级提示（data-testid 可断言），并以 active+degraded 为门', () => {
    expect(spotlight).toMatch(
      /omniStage\.active && omniStage\.mode === 'degraded' && omniStage\.notice/,
    );
    expect(spotlight).toContain('data-testid="omni-stage-degrade-notice"');
  });

  test('字幕复用既有 SubtitleBar（dispatch subtitleUpdated，不另做字幕 UI）', () => {
    expect(spotlight).toMatch(/subtitleUpdated\(\{/);
    expect(spotlight).toMatch(/omniStage\.subtitle/);
  });

  test('全双工字幕从 hook 转给桥（ceo-chat）', () => {
    expect(ceoChat).toMatch(/omniStageBridge\.setSubtitle\(omniSubtitle\)/);
  });

  // plan 197 §36 #3：舞台折叠时降级提示也要看得到 ⇒ 同步到输入框上方的状态行。
  test('降级提示同步到输入框上方（ceo-chat 订阅桥快照，门与舞台一致）', () => {
    expect(ceoChat).toContain("import { useOmniStage } from '../../hooks/useOmniStage';");
    expect(ceoChat).toMatch(/const omniStage = useOmniStage\(\);/);
    expect(ceoChat).toMatch(
      /omniStage\.active && omniStage\.mode === 'degraded' && omniStage\.notice/,
    );
    expect(ceoChat).toContain('data-testid="voice-omni-stage-notice"');
    expect(ceoChat).toMatch(/data-testid="voice-omni-stage-notice"[\s\S]{0,200}?\{omniStage\.notice\}/);
  });

  // plan 197 §36 #4：刚起 live-studio 不必等退避窗口 —— 舞台与状态行都能「立即重试」。
  test('桥提供 retryNow()，舞台与状态行的「立即重试」都接到它', () => {
    expect(bridge).toMatch(/retryNow\(\): void \{/);
    expect(bridge).toMatch(/retryNow\(\): void \{[\s\S]{0,200}?probeFailures = 0;[\s\S]{0,80}?void runProbe\(\);/);
    expect(spotlight).toMatch(/data-testid="omni-stage-retry"[\s\S]{0,120}?onClick=\{omniStageBridge\.retryNow\}/);
    expect(ceoChat).toMatch(/data-testid="voice-omni-stage-retry"[\s\S]{0,120}?onClick=\{omniStageBridge\.retryNow\}/);
  });
});

describe('W7 — 会话中途掉线也显式降级', () => {
  test('StagePanel 的 push 失败上报宿主（onPushError）', () => {
    const panel = stagePanel.slice(stagePanel.indexOf('stagePushAudio'));
    expect(panel).toMatch(/catch[\s\S]{0,300}?onPushError\?\.\(/);
  });

  test('舞台把 onPushError 接到桥的 degrade', () => {
    expect(spotlight).toMatch(/onPushError=\{[\s\S]{0,120}?omniStageBridge\.degrade\(/);
  });
});

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = resolve(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        walk(p);
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
        out.push(p);
      }
    }
  };
  walk(dir);
  return out;
}
