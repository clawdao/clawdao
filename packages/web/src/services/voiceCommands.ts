/**
 * Voice command detection utilities.
 * Detects stop/close/end commands from STT transcripts.
 */

const DEFAULT_STOP_COMMANDS = [
  '结束',
  '关闭',
  '停止',
  '别听了',
  '退下',
  '再见',
  '拜拜',
  '关机',
  '停下',
  '安静',
  '闭嘴',
  'stop',
  'close',
  'end',
  'shut down',
  'goodbye',
];

/**
 * Check if the given text is a voice stop command.
 * @param customCommands Optional custom stop commands from employee config.
 */
export function isVoiceStopCommand(text: string, customCommands?: string[]): boolean {
  const normalized = text.trim().toLowerCase();
  const commands = customCommands && customCommands.length > 0
    ? customCommands
    : DEFAULT_STOP_COMMANDS;
  return commands.some((cmd) => normalized.includes(cmd.toLowerCase()));
}

/**
 * Default voice stop commands list (for settings UI).
 */
export function getDefaultStopCommands(): string[] {
  return [...DEFAULT_STOP_COMMANDS];
}

/**
 * Parse custom voice commands from employee extensions.voice config.
 */
export function parseVoiceCommands(voiceConfig: Record<string, unknown> | undefined): {
  wakeWord: string | undefined;
  stopCommands: string[] | undefined;
} {
  if (!voiceConfig) return { wakeWord: undefined, stopCommands: undefined };
  const wakeWord = voiceConfig.wakeWord as string | undefined;
  const stopCommands = voiceConfig.stopCommands as string[] | undefined;
  return { wakeWord, stopCommands };
}
