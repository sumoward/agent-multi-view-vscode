import type { FromWebview } from './protocol';

type ShortcutEvent = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code'>;
type ShortcutAction = Extract<FromWebview, { type: 'global' | 'focusQuadrant' }>;

export function terminalShortcut(e: ShortcutEvent): ShortcutAction | undefined {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  switch (e.code) {
    case 'Digit1': return { type: 'focusQuadrant', id: 1 };
    case 'Digit2': return { type: 'focusQuadrant', id: 2 };
    case 'Digit3': return { type: 'focusQuadrant', id: 3 };
    case 'Digit4': return { type: 'focusQuadrant', id: 4 };
    case 'KeyZ': return { type: 'global', command: 'zoom' };
    case 'KeyN': return { type: 'global', command: 'jump' };
    case 'KeyY': return { type: 'global', command: 'quickApprove' };
    case 'KeyB': return { type: 'global', command: 'broadcast' };
  }
}
