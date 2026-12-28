/**
 * Agent Marketplace Demo Registry
 *
 * Built-in fallback registry data used when the remote registry
 * is unreachable (e.g., no internet, or registry URL not configured).
 * This ensures the marketplace UI is functional out of the box.
 */

import type { MarketRegistryIndex } from './marketplace';

export const demoRegistryIndex: MarketRegistryIndex = {
  version: '1.0.0',
  updatedAt: new Date().toISOString(),
  agents: [
    {
      id: 'self-evolution',
      name: 'self-evolution',
      displayName: 'Self-Evolution Agent',
      version: '1.0.0',
      description:
        'Autonomous development agent that can analyze, plan, and implement code changes. Supports evolve: commands with checkpoint approval workflow.',
      author: 'ClawDao',
      tags: ['development', 'automation', 'code-generation', 'self-evolution'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=self-evolution',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/self-evolution/manifest.yml',
      updatedAt: '2026-05-05T00:00:00Z',
      rating: 4.8,
      downloadCount: 128,
    },
    {
      id: 'coding-assistant',
      name: 'coding-assistant',
      displayName: 'Coding Assistant',
      version: '2.1.0',
      description:
        'General-purpose coding assistant with support for multiple languages. Integrates with your IDE and provides intelligent code completions, explanations, and refactoring suggestions.',
      author: 'OpenCode Team',
      tags: ['coding', 'assistant', 'productivity', 'llm'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=coding-assistant',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/coding-assistant/manifest.yml',
      updatedAt: '2026-04-20T00:00:00Z',
      rating: 4.5,
      downloadCount: 3420,
    },
    {
      id: 'knowledge-base',
      name: 'knowledge-base',
      displayName: 'Knowledge Base Agent',
      version: '1.2.0',
      description:
        'Long-term memory agent with RAG capabilities. Stores and retrieves information from your documents, notes, and conversations using vector search.',
      author: 'ClawDao',
      tags: ['memory', 'rag', 'knowledge', 'search'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=knowledge-base',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/knowledge-base/manifest.yml',
      updatedAt: '2026-04-15T00:00:00Z',
      rating: 4.2,
      downloadCount: 856,
    },
    {
      id: 'web-scraper',
      name: 'web-scraper',
      displayName: 'Web Scraper',
      version: '1.0.3',
      description:
        'Intelligent web scraping agent with structured data extraction. Supports XPath, CSS selectors, and AI-powered content understanding.',
      author: 'DataTools',
      tags: ['scraping', 'data', 'automation', 'web'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=web-scraper',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/web-scraper/manifest.yml',
      updatedAt: '2026-03-28T00:00:00Z',
      rating: 3.9,
      downloadCount: 567,
    },
    {
      id: 'translator',
      name: 'translator',
      displayName: 'Multi-Language Translator',
      version: '3.0.0',
      description:
        'High-quality translation agent supporting 50+ languages. Uses advanced NLLB and GPT models for context-aware translations.',
      author: 'LinguaTech',
      tags: ['translation', 'language', 'nlp', 'i18n'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=translator',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/translator/manifest.yml',
      updatedAt: '2026-04-01T00:00:00Z',
      rating: 4.6,
      downloadCount: 2103,
    },
    {
      id: 'image-generator',
      name: 'image-generator',
      displayName: 'Image Generator',
      version: '1.5.0',
      description:
        'AI image generation agent powered by Stable Diffusion and FLUX. Supports text-to-image, image-to-image, and inpainting.',
      author: 'VisionLab',
      tags: ['image', 'generation', 'ai', 'creative'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=image-generator',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/image-generator/manifest.yml',
      updatedAt: '2026-04-10T00:00:00Z',
      rating: 4.3,
      downloadCount: 1543,
    },
    {
      id: 'data-analyst',
      name: 'data-analyst',
      displayName: 'Data Analyst',
      version: '2.0.1',
      description:
        'Data analysis and visualization agent. Can process CSV, Excel, JSON files and generate charts, summaries, and insights.',
      author: 'AnalyticsPro',
      tags: ['data', 'analysis', 'visualization', 'charts'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=data-analyst',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/data-analyst/manifest.yml',
      updatedAt: '2026-03-15T00:00:00Z',
      rating: 4.1,
      downloadCount: 987,
    },
    {
      id: 'meeting-summarizer',
      name: 'meeting-summarizer',
      displayName: 'Meeting Summarizer',
      version: '1.1.0',
      description:
        'Automatically transcribe and summarize meetings. Supports real-time transcription, action item extraction, and meeting minutes generation.',
      author: 'MeetAI',
      tags: ['meeting', 'transcription', 'summary', 'productivity'],
      icon: 'https://api.dicebear.com/7.x/bottts/svg?seed=meeting-summarizer',
      manifestUrl:
        'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/agents/meeting-summarizer/manifest.yml',
      updatedAt: '2026-04-25T00:00:00Z',
      rating: 4.4,
      downloadCount: 1120,
    },
  ],
};
