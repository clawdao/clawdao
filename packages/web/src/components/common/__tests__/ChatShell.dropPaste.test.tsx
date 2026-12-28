// @vitest-environment jsdom
/**
 * ChatShell.dropPaste.test.tsx — v1.0.27-pi bug 025 regression.
 *
 * The original ChatInput only accepted file uploads via the wrapper
 * `<div>`'s drop handler. Three input methods were broken or
 * inconsistent:
 *
 *   1. **Paste files** (Cmd+V with a screenshot / Finder file in the
 *      clipboard) — the textarea ignored clipboard files entirely.
 *      The user expected "paste = attach", like Slack / Discord.
 *   2. **Drop text on the wrapper** (e.g. the gap between textarea
 *      and toolbar) — the wrapper `<div>` isn't a default text-drop
 *      target, so the drop fell on the floor. Drops that landed on
 *      the textarea itself worked via browser default, but anything
 *      in the empty card area was lost.
 *   3. **Drop files on the wrapper** — this one already worked, but
 *      the test pins the contract so future refactors don't break it.
 *
 * The fix extends the existing ChatInput so:
 *   - Paste with files → `onDropFiles` is called with the FileList,
 *     no text is inserted.
 *   - Paste with text only → default browser behaviour, no callback.
 *   - Drop files on wrapper → `onDropFiles` called (regression pin).
 *   - Drop text on wrapper → text spliced into the textarea at the
 *     current cursor position.
 *   - Drop text directly on the textarea → browser default; we must
 *     NOT preventDefault (would cancel the at-target insertion).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import { ChatInput } from '../ChatShell';

/**
 * jsdom's `DataTransfer` is partial — `files` and `types` are
 * enough for our handler logic, but we still need to construct one
 * to fire `drop` and `paste` events. This helper keeps the test
 * bodies focused on behaviour rather than plumbing.
 */
function makeDataTransfer(opts: {
  text?: string;
  files?: File[];
  types?: string[];
}): DataTransfer {
  const dt: any = {
    types: opts.types ?? (opts.files?.length ? ['Files'] : ['text/plain']),
    files: {
      length: opts.files?.length ?? 0,
      item: (i: number) => opts.files?.[i] ?? null,
      ...(opts.files ?? []),
    },
    getData: (type: string) => {
      if (type === 'text/plain') return opts.text ?? '';
      return '';
    },
  };
  return dt as DataTransfer;
}

function makeFile(name: string, type = 'text/plain', content = 'hello'): File {
  // jsdom File accepts BlobPart[]; cast through any to keep the
  // call site compact and avoid pulling in the @types/node File
  // signature just for tests.
  return new File([content], name, { type }) as unknown as File;
}

describe('ChatInput — v1.0.27-pi bug 025 paste + drop (text & files)', () => {
  let onDropFiles: ReturnType<typeof vi.fn>;
  let onChange: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    onDropFiles = vi.fn();
    onChange = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  // ── Paste: files → callback fires, no text inserted ────────────
  it('paste with files calls onDropFiles and inserts no text', () => {
    render(
      <ChatInput value="hi " onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const file = makeFile('shot.png', 'image/png');
    // The text payload mirrors what macOS puts in the clipboard when
    // you Cmd+C a file from Finder: filename as text. The handler
    // must discard it and only attach the file.
    const dt = makeDataTransfer({ files: [file], text: 'shot.png' });
    const textarea = screen.getByLabelText('message');

    fireEvent.paste(textarea, { clipboardData: dt });

    expect(onDropFiles).toHaveBeenCalledTimes(1);
    expect(onDropFiles.mock.calls[0][0].length).toBe(1);
    expect(onDropFiles.mock.calls[0][0][0].name).toBe('shot.png');
    // The handler preventDefault'd the paste, so our own onChange
    // (driven by handlePaste) must NOT fire — the only mutation is
    // the attachment going through `onDropFiles`.
    expect(onChange).not.toHaveBeenCalled();
  });

  // ── Paste: text only → handler is a no-op, default behaviour ───
  it('paste with text only does not call onDropFiles and leaves default behaviour alone', () => {
    render(
      <ChatInput value="hi " onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const dt = makeDataTransfer({ text: 'pasted' });
    const textarea = screen.getByLabelText('message');

    fireEvent.paste(textarea, { clipboardData: dt });

    // Files list is empty → handler returns early without
    // preventDefault. The browser's default insertion runs in a
    // real browser (jsdom doesn't simulate that), so we only assert
    // our handler is silent here.
    expect(onDropFiles).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  // ── Paste: multiple files → all attached ───────────────────────
  it('paste with multiple files forwards the full FileList', () => {
    const a = makeFile('a.png', 'image/png');
    const b = makeFile('b.md', 'text/markdown');
    render(
      <ChatInput value="" onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const dt = makeDataTransfer({ files: [a, b] });
    const textarea = screen.getByLabelText('message');

    fireEvent.paste(textarea, { clipboardData: dt });

    expect(onDropFiles).toHaveBeenCalledTimes(1);
    const arg = onDropFiles.mock.calls[0][0];
    expect(arg.length).toBe(2);
    expect(arg[0].name).toBe('a.png');
    expect(arg[1].name).toBe('b.md');
  });

  // ── Paste: no onDropFiles wired → handler is a no-op ───────────
  it('paste is a no-op when host did not pass onDropFiles', () => {
    render(
      <ChatInput value="" onChange={onChange} onSubmit={vi.fn()} isProcessing={false} />,
    );
    const file = makeFile('a.png', 'image/png');
    const dt = makeDataTransfer({ files: [file] });
    const textarea = screen.getByLabelText('message');

    fireEvent.paste(textarea, { clipboardData: dt });

    // No callback wired → handler returns early. Browser default
    // runs (jsdom doesn't simulate; we only assert handler silence).
    expect(onChange).not.toHaveBeenCalled();
  });

  // ── Drop: files on wrapper → onDropFiles called ────────────────
  it('drop files on the wrapper div calls onDropFiles', () => {
    const { container } = render(
      <ChatInput value="" onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const wrapper = container.querySelector('textarea')!.parentElement!.parentElement!.parentElement!;
    const file = makeFile('doc.md', 'text/markdown');
    const dt = makeDataTransfer({ files: [file], types: ['Files'] });

    fireEvent.drop(wrapper, { dataTransfer: dt });

    expect(onDropFiles).toHaveBeenCalledTimes(1);
    expect(onDropFiles.mock.calls[0][0][0].name).toBe('doc.md');
  });

  // ── Drop: text on wrapper (not textarea) → spliced at cursor ──
  it('drop text on the wrapper div splices text at the textarea cursor', () => {
    const { container } = render(
      <ChatInput value="hello " onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(6, 6); // after "hello "

    // The drop target must NOT be the textarea itself — fire on the
    // outer wrapper (the Codex card div).
    const card = container.querySelector('textarea')!.parentElement!.parentElement!;
    const dt = makeDataTransfer({ text: 'world', types: ['text/plain'] });
    fireEvent.drop(card, { dataTransfer: dt });

    expect(onDropFiles).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith('hello world');
  });

  // ── Drop: text directly on textarea → default, we must NOT
  //     preventDefault (would cancel the at-target insertion). ────
  it('drop text directly on the textarea does not splice twice (default wins)', () => {
    render(
      <ChatInput value="a " onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const textarea = screen.getByLabelText('message') as HTMLTextAreaElement;
    textarea.setSelectionRange(2, 2);

    const dt = makeDataTransfer({ text: 'b', types: ['text/plain'] });
    fireEvent.drop(textarea, { dataTransfer: dt });

    // Our handler must bail out for TEXTAREA targets. jsdom's
    // DataTransfer doesn't auto-insert text, so we can only assert
    // that we did NOT call onChange ourselves.
    expect(onChange).not.toHaveBeenCalled();
  });

  // ── Drop: empty text payload on wrapper → no-op ────────────────
  it('drop with no text/plain payload on the wrapper is a no-op', () => {
    const { container } = render(
      <ChatInput value="hi" onChange={onChange} onSubmit={vi.fn()} isProcessing={false} onDropFiles={onDropFiles} />,
    );
    const card = container.querySelector('textarea')!.parentElement!.parentElement!;
    const dt = makeDataTransfer({ types: ['text/uri-list'] }); // no text/plain
    fireEvent.drop(card, { dataTransfer: dt });

    expect(onChange).not.toHaveBeenCalled();
    expect(onDropFiles).not.toHaveBeenCalled();
  });
});
