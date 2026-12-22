export interface PulseEmbedUrlOptions {
  board?: string;
  example?: string;
  autorun?: boolean;
  hideDebug?: boolean;
  hideToolbar?: boolean;
  mode?: "pro" | "kids" | "classroom" | "expert";
}

export function buildEmbedUrl(baseUrl: string, options?: PulseEmbedUrlOptions): string;

export interface PulseEmbedElementInstance extends HTMLElement {
  run(): void;
  pause(): void;
  reset(): void;
  sendUart(textOrBytes: string | Uint8Array | number[]): void;
  loadHex(hex: string, autorun?: boolean): void;
  loadBoard(boardId: string): void;
  loadExample(exampleId: string): void;
}

export const PulseEmbedElement: {
  new (): PulseEmbedElementInstance;
  readonly observedAttributes: string[];
} | null;

declare global {
  interface HTMLElementTagNameMap {
    "pulse-embed": PulseEmbedElementInstance;
  }
}
