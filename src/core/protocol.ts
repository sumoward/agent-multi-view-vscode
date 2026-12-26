export interface PaneView {
  id: number;
  label: string;
  provider: string;
  providerTooltip: string;
  footerLeft: string;
  footerRight: string;
  fontSize: number;
  hint: string;
  attention: { prompt: string; approve?: string; deny?: string } | null;
}

export interface ViewState {
  detachedElsewhere: boolean;
  docked: boolean;
  activeCount: number;
  mode: 'adaptive' | 'fixed';
  twoPaneSplit: 'auto' | 'horizontal' | 'vertical';
  anchor: 'bottom' | 'right' | 'left' | 'top';
  zoomed: number | null;
  focused: number;
  rowRatio: number;
  topColRatio: number;
  botColRatio: number;
  syncCrosshair: boolean;
  globalSize: number;
  fontFamily: string;
  waiting: number;
  strip: string;
  ratioText: string;
  panes: PaneView[];
}

export type ToWebview =
  | { type: 'state'; state: ViewState }
  | { type: 'reset'; id: number; data: string }
  | { type: 'data'; id: number; data: string }
  | { type: 'clear'; id: number }
  | { type: 'focus'; id: number };

export type PaneCommand = 'menu' | 'launch' | 'worktree' | 'diff' | 'fontDown' | 'fontUp' | 'zoom' | 'rename' | 'approve' | 'deny' | 'activate';
export type GlobalCommand = 'mode' | 'jump' | 'quickApprove' | 'broadcast' | 'fontDown' | 'fontUp' | 'reset' | 'zoom' | 'detach' | 'json' | 'settings';

export type FromWebview =
  | { type: 'ready' }
  | { type: 'pane'; id: number; command: PaneCommand }
  | { type: 'count'; count: number }
  | { type: 'global'; command: GlobalCommand }
  | { type: 'input'; id: number; data: string }
  | { type: 'resize'; id: number; cols: number; rows: number }
  | { type: 'focus'; id: number }
  | { type: 'focusQuadrant'; id: number }
  | { type: 'viewFocus'; focused: boolean }
  | { type: 'ratios'; rowRatio: number; topColRatio: number; botColRatio: number };
