import type { BiasharaOneBridge } from '../../preload/index.js';

declare global {
  interface Window {
    biasharaOne: BiasharaOneBridge;
  }
}
export {};
