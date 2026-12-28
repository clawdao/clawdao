/**
 * Tool Calling Agent — ClawDao Agent SDK 示例
 *
 * 演示如何创建支持 Tool Calling 的 Agent。
 * 该 Agent 提供了一个 "get_weather" 工具，可以查询天气。
 */

import { createAgentWithTools, defineAgentConfig, generateManifest } from '@clawdao/agent-sdk';

const config = defineAgentConfig({
  id: 'weather-agent',
  displayName: 'Weather Agent',
  description: 'An agent that can check the weather using tool calls',
  version: '1.0.0',
  author: 'ClawDao Team',
  tags: ['demo', 'tools', 'weather'],
});

// Mock weather data
const weatherDB: Record<string, { temp: number; condition: string }> = {
  beijing: { temp: 22, condition: 'Sunny' },
  shanghai: { temp: 25, condition: 'Cloudy' },
  tokyo: { temp: 20, condition: 'Rainy' },
  london: { temp: 15, condition: 'Overcast' },
};

const agent = createAgentWithTools({
  config,
  onInputText: async (text, _sessionId) => {
    return `I'll check the weather for you. You asked: "${text}"`;
  },
  tools: [
    {
      definition: {
        name: 'get_weather',
        description: 'Get current weather for a city',
        parameters: {
          type: 'object',
          properties: {
            city: {
              type: 'string',
              description: 'City name in English (e.g. beijing, shanghai, tokyo, london)',
            },
          },
          required: ['city'],
        },
      },
      handler: async (args) => {
        const city = (args.city as string).toLowerCase().trim();
        const data = weatherDB[city];
        if (!data) {
          throw new Error(`City "${city}" not found. Available: ${Object.keys(weatherDB).join(', ')}`);
        }
        return {
          city,
          temperature: data.temp,
          condition: data.condition,
          unit: 'Celsius',
        };
      },
    },
  ],
});

async function main() {
  console.log('Connecting to ClawDao Module Bus...');
  const connected = await agent.connect('ws://localhost:18790/ws');
  console.log('Tool-calling agent connected!');

  process.on('SIGINT', () => {
    console.log('\nDisconnecting...');
    connected.disconnect();
    process.exit(0);
  });
}

main().catch(console.error);
