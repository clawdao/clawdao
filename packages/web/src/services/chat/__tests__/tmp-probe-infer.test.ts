import { describe, it } from 'vitest';
import { inferBashAction } from '../../../../../clawdao/src/shared/exec-summary';

describe('probe', () => {
  it('real commands', () => {
    const cmds = [
      'cd /Users/devuser/Documents/projects/Agents/clawdao-image-factory && echo "=== ROOT ===" && ls -la && echo && echo "=== TREE (depth 2, no node_modules) ===" && find . -maxdepth 2 -not -path "*/node_modules/*" | head -80',
      'cd /Users/devuser/Documents/projects/Agents/clawdao-image-factory && echo "=== GIT STATUS ===" && git status --short 2>&1 | head -50 && echo && echo "=== RECENT COMMITS ===" && git log --oneline -10',
      'cd /Users/devuser/Documents/projects/Agents/clawdao-image-factory && echo "=== DIFF STAT ===" && git diff --stat && echo && echo "=== DIFF spec.css ===" && git diff configs/poster-html/spec.css | head -250',
    ];
    for (const c of cmds) {
      console.log('=>', JSON.stringify(inferBashAction(c)));
    }
  });
});
