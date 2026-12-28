/**
 * components/common/ProductLink.tsx — Plan fix-01 (v1.0.29) · ADR-039 · R15
 *
 * Drop-in replacement for the native `<a>` element inside
 * `ChatBubble`'s markdown render. Identifies "product" links (URL
 * and absolute file / directory paths emitted by an agent) and
 * routes their click to `dockOpener.openProductTarget`, which
 * surfaces the target inside the right dock.
 *
 * Why replace `<a>` instead of letting react-markdown emit anchors
 * with `target="_blank"`?
 *   - The native anchor opens the system browser or the OS file
 *     manager, which breaks the "left = command, right = result"
 *     experience the user asked for (2026-09-10).
 *   - The native anchor has no place to inject the hover hint
 *     "在右侧 Dock 打开".
 *   - React-markdown's anchor renderer is also a single hook for
 *     us to add the staleness / classification guards.
 *
 * 2026-09-10 — W1: classify → dockOpener; currentAppPath from
 * `selectActiveProject` (W2 swaps to `useBoundAppForDock` which
 * knows the per-route bound project).
 */
import React, { useCallback } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { selectActiveProject } from '../../store/slices/project.slice';
import { selectFileRootPath } from '../../store/slices/file.slice';
import {
  classifyProductTarget,
  openProductTarget,
} from '../../services/appDock/dockOpener';

export interface ProductLinkProps {
  /** Raw href as emitted by react-markdown (may include angle
   *  brackets from agent text). */
  href: string;
  /** Visible label. */
  children?: React.ReactNode;
  /** Optional className for markdown prose integration. */
  className?: string;
  /** Force a particular title (overrides the default tooltip). */
  title?: string;
}

/**
 * Read the current-app and space root paths used by the
 * ownership resolver. W2 will replace this with
 * `useBoundAppForDock(route)` once the per-route binding is
 * wired; for W1 the boss stage and session panel both fall back
 * to the active project.
 */
function useOwnerInputs(): { currentAppPath: string | null; spaceRootPath: string | null } {
  const activeProject = useAppSelector(selectActiveProject);
  // v1.0.31 — read the single primitive we need instead of the whole
  // `selectFileState` projection. `ProductLink` renders inside every
  // markdown link, so subscribing it to the full file scope made each
  // directory listing write re-render every link in the transcript.
  const spaceRootPath = useAppSelector(selectFileRootPath);
  return {
    currentAppPath: activeProject?.path ?? null,
    spaceRootPath,
  };
}

export function ProductLink({ href, children, className, title }: ProductLinkProps) {
  const dispatch = useAppDispatch();
  const { currentAppPath, spaceRootPath } = useOwnerInputs();
  const target = React.useMemo(() => classifyProductTarget(href), [href]);

  const onClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>) => {
      // Modifier keys = user explicitly wants the system behavior
      // (e.g. cmd+click in the OS convention). Honor that.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      // Middle-click should also bypass.
      if (e.button !== 0) return;
      e.preventDefault();
      if (!target) return;

      void openProductTarget(href, {
        currentAppPath,
        spaceRootPath,
        dispatch: (a) => dispatch(a as never),
      });
    },
    [dispatch, href, target, currentAppPath, spaceRootPath],
  );

  // Visual style intentionally matches the markdown `prose` link
  // so the swap is invisible to the user.
  const mergedClassName =
    className ??
    'text-claude-accent underline hover:text-claude-accent/80 break-all';

  return (
    <a
      href={href}
      onClick={onClick}
      className={mergedClassName}
      title={title ?? '在右侧 Dock 打开'}
      data-testid={target ? 'product-link' : 'product-link-unclassified'}
      data-product-kind={target?.kind ?? 'unknown'}
    >
      {children ?? href}
    </a>
  );
}
