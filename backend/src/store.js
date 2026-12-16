import { CURRENT_VERSION } from './migrate.js';
import { DocumentStore } from './storage/document.js';
import { FileAdapter } from './storage/fileAdapter.js';

/**
 * JSON-file store for local development.
 *
 * Kept under its original name and constructor signature so existing callers
 * and tests are unaffected; the domain logic now lives in DocumentStore and is
 * shared with the Postgres backend.
 */
export class TaskStore extends DocumentStore {
  constructor(file) {
    super(new FileAdapter(file));
  }

  get file() {
    return this._adapter.file;
  }

  /** Path of the v1 backup written during migration, or null. */
  get backupPath() {
    return this._adapter.backupPath;
  }
}

export { CURRENT_VERSION };
