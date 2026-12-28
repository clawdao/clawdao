/**
 * Adapter template generator (v1.0.18).
 *
 * 见 `docs/plans/v1/07-agent-ecosystem.md` §v1.0.18。
 *
 * Generates a starter adapter project at the given directory.  Two
 * templates: TypeScript and JavaScript.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type TemplateKind = 'typescript' | 'javascript';

export interface TemplateOptions {
  /** Adapter id (lowercase, hyphens). */
  id: string;
  /** Human-readable display name. */
  displayName: string;
  /** Author name. */
  author: string;
  /** Output directory. */
  outDir: string;
  /** Template kind. */
  kind: TemplateKind;
}

/**
 * Generate a starter adapter in `outDir`.
 *
 * @returns the list of files created.
 */
export function generateTemplate(options: TemplateOptions): string[] {
  const files: string[] = [];
  mkdirSync(options.outDir, { recursive: true });

  // package.json
  const pkg = {
    name: `@clawdao-adapter/${options.id}`,
    version: '0.1.0',
    description: options.displayName,
    type: 'module',
    main: options.kind === 'typescript' ? './dist/index.js' : './index.js',
    dependencies: {
      '@clawdao/agent-sdk': '^0.2.0',
    },
    devDependencies: options.kind === 'typescript' ? { typescript: '^5.7.0' } : {},
    scripts: options.kind === 'typescript' ? { build: 'tsc' } : {},
  };
  const pkgPath = join(options.outDir, 'package.json');
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
  files.push(pkgPath);

  // manifest.yml
  const manifestPath = join(options.outDir, 'manifest.yml');
  writeFileSync(manifestPath, `apiVersion: v1
kind: Agent
metadata:
  name: ${options.id}
  displayName: ${options.displayName}
  description: TODO
  version: 0.1.0
  author: ${options.author}
  tags: []
spec:
  type: ${options.id}
  possibleEvents:
    - input:text
    - input:voice
    - output:gen-ai:chat:message
`);
  files.push(manifestPath);

  // source file
  if (options.kind === 'typescript') {
    const srcPath = join(options.outDir, 'src/index.ts');
    mkdirSync(join(options.outDir, 'src'), { recursive: true });
    writeFileSync(srcPath, `import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';

const agent = createAgent({
  config: defineAgentConfig({
    id: '${options.id}',
    displayName: '${options.displayName}',
    description: 'TODO: describe your agent',
  }),
  onInputText: async (text) => {
    // TODO: implement your agent logic
    return \`Echo: \${text}\`;
  },
});

async function main() {
  const url = process.env.CLAWDAO_BUS_URL || 'ws://localhost:18790';
  await agent.connect(url);
  console.log('${options.displayName} connected to', url);
}

main().catch((err) => {
  console.error('Failed to start agent:', err);
  process.exit(1);
});
`);
    files.push(srcPath);

    const tsconfigPath = join(options.outDir, 'tsconfig.json');
    writeFileSync(tsconfigPath, JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        strict: true,
        outDir: './dist',
        rootDir: './src',
      },
      include: ['src'],
    }, null, 2));
    files.push(tsconfigPath);
  } else {
    const srcPath = join(options.outDir, 'index.js');
    writeFileSync(srcPath, `import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';

const agent = createAgent({
  config: defineAgentConfig({
    id: '${options.id}',
    displayName: '${options.displayName}',
    description: 'TODO: describe your agent',
  }),
  onInputText: async (text) => {
    return \`Echo: \${text}\`;
  },
});

const url = process.env.CLAWDAO_BUS_URL || 'ws://localhost:18790';
await agent.connect(url);
console.log('${options.displayName} connected to', url);
`);
    files.push(srcPath);
  }

  // README.md
  const readmePath = join(options.outDir, 'README.md');
  writeFileSync(readmePath, `# ${options.displayName}

Custom ClawDao adapter.

## Quick start

\`\`\`bash
yarn install
yarn build    # TypeScript only
node dist/index.js  # or: node index.js
\`\`\`

## Configuration

- \`CLAWDAO_BUS_URL\` — WebSocket URL of the module bus (default: \`ws://localhost:18790\`)

## Manifest

Edit \`manifest.yml\` to customize your agent metadata.

## License

MIT
`);
  files.push(readmePath);

  return files;
}
