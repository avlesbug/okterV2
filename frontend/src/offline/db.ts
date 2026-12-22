/** Offline-first IndexedDB storage for active workout drafts & rest timer state. */
import Dexie, { type Table } from 'dexie';
import type { SessionSet } from '../api/client';

export interface ActiveDraft {
  sessionId: number;
  name: string;
  notes: string;
  sets: SessionSet[];
  restEndsAt: number | null; // epoch ms — survives iOS screen lock!
  restDurationSec: number;
  dirty: boolean;
  updatedAt: number;
}

class OkterOfflineDB extends Dexie {
  drafts!: Table<ActiveDraft, number>;

  constructor() {
    super('okterV2');
    this.version(1).stores({
      drafts: 'sessionId, updatedAt',
    });
  }
}

export const offlineDb = new OkterOfflineDB();
