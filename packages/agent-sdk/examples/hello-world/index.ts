/**
 * Hello World Agent — ClawDao Agent SDK 示例
 *
 * 一个最简单的 Agent，接收文本输入并返回问候语。
 * 演示了如何使用 @clawdao/agent-sdk 创建自定义 Agent。
 */

import { createAgent, defineAgentConfig, generateManifest } from '@clawdao/agent-sdk';

const config = defineAgentConfig({
  id: 'hello-world',
  displayName: 'Hello World Agent',
  description: 'A simple demo agent that greets users',
  version: '1.0.0',
  author: 'ClawDao Team',
  tags: ['demo', 'hello-world'],
});

const agent = createAgent({
  config,
  onInputText: async (text, _sessionId) => {
    return `Hello! You said: "${text}"`;
  },
});

async function main() {
  console.log('Connecting to ClawDao Module Bus...');
  const connected = await agent.connect('ws://localhost:18790/ws');
  console.log('Agent connected! Listening for input:text events...');

  // Handle graceful shutdown
  process.on('SIGINT', () => {
    console.log('\nDisconnecting...');
    connected.disconnect();
    process.exit(0);
  });
}

main().catch(console.error);

// Generate manifest for registry publishing
const manifest = generateManifest(config);
console.log('\n--- Agent Manifest ---');
console.log(JSON.stringify(manifest, null, 2));
