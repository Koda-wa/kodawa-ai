import type { KodawaApi } from '@shared/ipc-types';

declare global {
  interface Window {
    kodawa: KodawaApi;
  }
}

export {};
