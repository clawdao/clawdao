/**
 * LiveChatAdapter — abstracts live chat platform interaction for live streaming.
 *
 * For v1, this provides a simulated polling interface. Messages arrive via
 * the onMessage callback, and replies can be sent back to the platform.
 * Real platform integration (Douyin, Bilibili, etc.) will replace the
 * polling mechanism in a later phase.
 */

export interface ChatMessage {
  userId: string;
  text: string;
  timestamp: string;
  /** Optional display name */
  userName?: string;
  /** Optional platform source identifier */
  platform?: string;
}

export class LiveChatAdapter {
  private pollingTimer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private platform: string = '';
  private onMessage: ((msg: ChatMessage) => void) | null = null;
  private simulatedUserIndex = 0;

  // Simulated chat users for v1 testing
  private readonly simulatedUsers = [
    { id: 'user_001', name: '热心观众' },
    { id: 'user_002', name: '技术爱好者' },
    { id: 'user_003', name: 'AI探索者' },
    { id: 'user_004', name: '直播粉丝' },
    { id: 'user_005', name: '开发者小王' },
  ];

  // Simulated messages for v1 testing
  private readonly simulatedMessages = [
    '你好，能听到吗？',
    '这个数字人好厉害！',
    '请问是用什么技术做的？',
    '可以切换不同的角色吗？',
    '支持哪些平台直播？',
    '能实时回答问题吗？',
    '这个AI员工能做什么工作？',
    '太酷了，我也想试试！',
    '直播画质不错',
    '加油！期待更多功能',
    '#666',
    '点赞关注了',
  ];

  /**
   * Start polling for chat messages.
   * In v1, this generates simulated messages for testing.
   *
   * @param platform  The live streaming platform (e.g. 'douyin', 'bilibili')
   * @param onMessage Callback invoked when a new chat message arrives
   */
  startPolling(platform: string, onMessage: (msg: ChatMessage) => void): void {
    if (this.isRunning) {
      this.stopPolling();
    }

    this.isRunning = true;
    this.platform = platform;
    this.onMessage = onMessage;

    console.log(`[LiveChatAdapter] Started polling for platform: ${platform}`);

    // For v1, simulate messages every 5-15 seconds
    this.pollingTimer = setInterval(() => {
      if (!this.onMessage) return;

      const user = this.simulatedUsers[this.simulatedUserIndex % this.simulatedUsers.length];
      const msgText = this.simulatedMessages[
        Math.floor(Math.random() * this.simulatedMessages.length)
      ];

      this.simulatedUserIndex++;

      const chatMsg: ChatMessage = {
        userId: user.id,
        userName: user.name,
        text: msgText,
        timestamp: new Date().toISOString(),
        platform: this.platform,
      };

      console.log(`[LiveChatAdapter] Simulated message from ${user.name}: ${msgText}`);
      this.onMessage(chatMsg);
    }, 5000 + Math.random() * 10000);
  }

  /**
   * Stop polling for chat messages.
   */
  stopPolling(): void {
    if (this.pollingTimer !== null) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
    this.isRunning = false;
    this.onMessage = null;
    console.log('[LiveChatAdapter] Stopped polling');
  }

  /**
   * Send a reply to a chat user.
   * In v1, this logs the reply; real platform integration will send it
   * to the actual chat platform.
   *
   * @param userId  The target user ID
   * @param text    The reply text
   */
  sendReply(userId: string, text: string): void {
    console.log(`[LiveChatAdapter] Reply to ${userId}: ${text}`);
    // In v1, just log the reply. Real platform integration will
    // dispatch via the platform's API (e.g. Douyin comment reply).
  }

  /**
   * Check whether the adapter is currently polling.
   */
  get isPolling(): boolean {
    return this.isRunning;
  }

  /**
   * Get the current platform name.
   */
  get currentPlatform(): string {
    return this.platform;
  }
}
