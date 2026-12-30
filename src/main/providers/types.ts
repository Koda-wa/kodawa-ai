import type { Role } from '@shared/ipc-types';
import type { ToolImage } from '../tools/types';

export interface ChatTurn {
  role: Role;
  text: string;
  /** Pictures the user attached (user turns only). */
  images?: ToolImage[];
}

export interface StreamResult {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface StreamRequest {
  modelId: string;
  system: string;
  turns: ChatTurn[];
  signal: AbortSignal;
  onText: (delta: string) => void;
}

export type ChatStreamer = (req: StreamRequest) => Promise<StreamResult>;
