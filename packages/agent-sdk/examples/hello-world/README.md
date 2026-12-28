# Hello World Agent Example

A minimal example of creating a custom agent for ClawDao using the `@clawdao/agent-sdk`.

## Quick Start

```bash
# Install dependencies
npm install

# Start the agent
npm start
```

Make sure ClawDao is running with the bus server-runtime on port 18790.

## How it works

1. `defineAgentConfig()` — Define agent metadata
2. `createAgent()` — Create an agent with an `onInputText` handler
3. `agent.connect()` — Connect to the Module Bus WebSocket
4. The agent listens for `input:text` events and responds with `output:gen-ai:chat:message`

## Publishing

Generate a manifest and save it to `registry/agents/hello-world.yml`:

```typescript
import { generateManifest } from '@clawdao/agent-sdk';
const manifest = generateManifest(config);
```
