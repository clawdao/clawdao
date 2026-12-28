/**
 * components/common/BottomToolbar.tsx — v1.0.28-pi plan 20 stage 6
 *
 * Bottom row of the Codex-style ChatInput card. Three render-prop
 * slots:
 *
 *   leftToolbar   — order of "+" / mic / paperclip icons
 *   centerToolbar — selector chips (project / KB / capability)
 *   rightToolbar  — model picker + send button (host controls order)
 *
 * ponytail: no opinions about what lives in any slot — ChatInput
 * stays a thin container. This component is just a 3-column flex.
 * The Send button is rendered by ChatInput itself, not here, since
 * it owns the submit/stop state machine.
 */
import React from 'react';

export interface BottomToolbarProps {
  leftToolbar?: React.ReactNode;
  centerToolbar?: React.ReactNode;
  rightToolbar?: React.ReactNode;
}

export const BottomToolbar: React.FC<BottomToolbarProps> = ({
  leftToolbar,
  centerToolbar,
  rightToolbar,
}) => {
  return (
    <div className="flex items-center gap-2 flex-wrap pt-2">
      <div className="flex items-center gap-1 shrink-0">{leftToolbar}</div>
      {centerToolbar && (
        <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">{centerToolbar}</div>
      )}
      {!centerToolbar && <div className="flex-1" />}
      <div className="flex items-center gap-2 shrink-0 ml-auto">{rightToolbar}</div>
    </div>
  );
};

export default BottomToolbar;
