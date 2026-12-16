import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';

import { emptyDocument, migrateDocument } from '../migrate.js';

/**
 * JSON-file persistence — the local development store.
 *
 * Writes land via temp-file + rename so a reader never sees a partial file,
 * and are serialized so overlapping requests cannot interleave. This adapter is
 * single-workspace by design: it keeps the existing on-disk file working.
 */
export class FileAdapter {
  #file;
  #document = emptyDocument();
  #writeQueue = Promise.resolve();
  #backupPath = null;

  constructor(file) {
    this.#file = path.resolve(file);
  }

  get file() {
    return this.#file;
  }

  get backupPath() {
    return this.#backupPath;
  }

  /**
   * Loads the file, migrating a legacy v1 array if necessary. Creates an empty
   * v2 document when the file is absent or blank. Throws without writing
   * anything when the file is corrupt or an unsupported version — failing
   * closed is deliberate, so a bad file is never silently replaced.
   */
  async load() {
    await mkdir(path.dirname(this.#file), { recursive: true });

    let raw;
    try {
      raw = await readFile(this.#file, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.#document = emptyDocument();
      await this.#flush();
      return this.#document;
    }

    if (raw.trim() === '') {
      this.#document = emptyDocument();
      await this.#flush();
      return this.#document;
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(`Task storage at ${this.#file} is not valid JSON: ${err.message}`);
    }

    // Throws UnsupportedDocumentError for anything unmigratable; nothing has
    // been written at this point, so the original file stays intact.
    const { document, migratedFromLegacy } = migrateDocument(parsed);

    if (migratedFromLegacy) {
      // Keep the original bytes before the first v2 write.
      this.#backupPath = `${this.#file}.v1-backup-${new Date().toISOString()}`;
      await writeFile(this.#backupPath, raw, { encoding: 'utf8', flag: 'wx' });
    }

    this.#document = document;
    if (migratedFromLegacy) await this.#flush();
    return this.#document;
  }

  /**
   * Applies the mutator to the in-memory document and writes it through.
   * @returns {Promise<{result: unknown, document: object}>}
   */
  async transact(mutator) {
    const result = mutator(this.#document);
    await this.#persist();
    return { result, document: this.#document };
  }

  async close() {
    // Let any in-flight write finish so the file is never left half-written.
    await this.#writeQueue.catch(() => {});
  }

  /** Serializes writes so overlapping requests cannot corrupt the file. */
  #persist() {
    const next = this.#writeQueue.then(
      () => this.#flush(),
      () => this.#flush(),
    );
    this.#writeQueue = next.catch(() => {});
    return next;
  }

  async #flush() {
    const tmp = `${this.#file}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(this.#document, null, 2)}\n`, 'utf8');
      await rename(tmp, this.#file);
    } catch (err) {
      await unlink(tmp).catch(() => {});
      throw err;
    }
  }
}
