import type { ReactNode } from '../react/index.js';

export interface Root {
  render(children: ReactNode): void;
  unmount(): void;
}

export function createRoot(container: Element | DocumentFragment): Root;
