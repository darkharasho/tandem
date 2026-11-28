/// <reference types="vite/client" />
import type { TandemApi } from '../shared/types';

declare global {
  interface Window {
    tandem: TandemApi;
  }
}
