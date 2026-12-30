import type { PaneEvent, TerminalEvent } from '@shared/ipc-types';

let paneSink: (e: PaneEvent) => void = () => undefined;
let terminalSink: (e: TerminalEvent) => void = () => undefined;

/** Set once the window exists. Panes read the full state when they open, so nothing is lost before that. */
export function setPaneSinks(pane: (e: PaneEvent) => void, terminal: (e: TerminalEvent) => void): void {
  paneSink = pane;
  terminalSink = terminal;
}

export function emitPane(e: PaneEvent): void {
  paneSink(e);
}

export function emitTerminal(e: TerminalEvent): void {
  terminalSink(e);
}
