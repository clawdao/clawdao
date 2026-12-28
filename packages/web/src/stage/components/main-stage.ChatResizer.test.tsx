// @vitest-environment jsdom
/**
 * main-stage.ChatResizer.test.tsx — v1.0.27-pi UX follow-up
 *
 * The CEO chat column got a draggable right-border so the
 * user can resize it freely between 280–720px (the user's
 * 2026-08-24 ask: "让它的右侧边框可以自由拖动"). This test
 * covers the drag math by firing real mouse events on
 * the rendered separator and asserting the clamped
 * width passed to onWidthChange.
 *
 * What we cover:
 *   1. Drag right by a moderate delta → onWidthChange
 *      fires with startWidth + delta (no clamp).
 *   2. Drag right past the upper bound (720) → clamps
 *      to 720.
 *   3. Drag left past the lower bound (280) → clamps
 *      to 280.
 *   4. mouseup releases the drag: a subsequent mousemove
 *      no longer fires onWidthChange (no leaked listeners).
 *   5. Resizer is a proper a11y separator
 *      (role=separator, aria-orientation=vertical).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import React from 'react';
import { ChatResizer } from './main-stage';

describe('ChatResizer — v1.0.27-pi UX follow-up', () => {
  beforeEach(() => {
    // mouseDown on the resizer sets body cursor + userSelect.
    // Reset them between tests so a leaked style doesn't
    // bleed into the next case.
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  });

  afterEach(() => {
    cleanup();
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  });

  it('moves the width by the drag delta (no clamp)', () => {
    const onWidthChange = vi.fn();
    render(<ChatResizer width={320} onWidthChange={onWidthChange} />);
    const handle = document.querySelector('[data-testid="ceo-chat-resizer"]') as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 200 }); // +100px drag
    fireEvent.mouseUp(document);

    // start 320 + 100 = 420 (within 280–720 → no clamp)
    expect(onWidthChange).toHaveBeenLastCalledWith(420);
  });

  it('clamps to 720 when dragging right past the upper bound', () => {
    const onWidthChange = vi.fn();
    render(<ChatResizer width={320} onWidthChange={onWidthChange} />);
    const handle = document.querySelector('[data-testid="ceo-chat-resizer"]') as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 600 }); // +500px → raw 820
    fireEvent.mouseUp(document);

    expect(onWidthChange).toHaveBeenLastCalledWith(720);
  });

  it('clamps to 280 when dragging left past the lower bound', () => {
    const onWidthChange = vi.fn();
    render(<ChatResizer width={320} onWidthChange={onWidthChange} />);
    const handle = document.querySelector('[data-testid="ceo-chat-resizer"]') as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 500 });
    fireEvent.mouseMove(document, { clientX: 100 }); // -400px → raw -80
    fireEvent.mouseUp(document);

    expect(onWidthChange).toHaveBeenLastCalledWith(280);
  });

  it('stops firing after mouseup (no leaked listeners)', () => {
    const onWidthChange = vi.fn();
    render(<ChatResizer width={320} onWidthChange={onWidthChange} />);
    const handle = document.querySelector('[data-testid="ceo-chat-resizer"]') as HTMLElement;

    fireEvent.mouseDown(handle, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 200 });
    fireEvent.mouseUp(document);
    const callsAtRelease = onWidthChange.mock.calls.length;

    // After mouseup, further mousemove should be ignored.
    fireEvent.mouseMove(document, { clientX: 800 });
    expect(onWidthChange.mock.calls.length).toBe(callsAtRelease);
  });

  it('renders as an a11y separator on the right border', () => {
    render(<ChatResizer width={320} onWidthChange={() => {}} />);
    const handle = document.querySelector('[data-testid="ceo-chat-resizer"]') as HTMLElement;
    expect(handle.getAttribute('role')).toBe('separator');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.getAttribute('aria-label')).toBe('拖动调整对话栏宽度');
    // visual style: thin hover indicator at the right edge
    expect(handle.className).toMatch(/cursor-ew-resize/);
    expect(handle.className).toMatch(/right-0/);
  });
});
