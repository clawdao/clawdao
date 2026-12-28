# Tool Calling Agent Example

Demonstrates how to create an agent with Tool Calling support using `@clawdao/agent-sdk`.

## Features

- `get_weather` tool: Returns mock weather data for supported cities
- Full Tool Call / Tool Result lifecycle

## Run

```bash
npm install
npm start
```

## Tool Definition

```typescript
{
  name: 'get_weather',
  description: 'Get current weather for a city',
  parameters: {
    type: 'object',
    properties: {
      city: { type: 'string', description: 'City name' },
    },
    required: ['city'],
  },
}
```
