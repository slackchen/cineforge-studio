import type { CineForgeBridge } from '../shared/types';

declare global {
  interface Window {
    cineforge: CineForgeBridge;
  }
}

export {};
