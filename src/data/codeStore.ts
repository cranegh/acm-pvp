// SPDX-License-Identifier: GPL-3.0-only

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { AppContext } from '../shared/core';
import type { ProblemDetails, SourceFile } from './api';
import { requireProblem } from './identity';
import { readSource, scanRoots } from './sources';

type LinkState = 'manual' | 'auto' | 'ambiguous' | 'none';
type SqlParam = string | number | null;
type SnapshotView = SourceFile['snapshots'][number];

const FILE_COLUMNS =
  'id, root_hash, relative_path, size, modified_at, missing, link, manual, problem_id, canonical_id';

interface FileRow {
  id: number;
  root_hash: string;
  relative_path: string;
  size: number;
  modified_at: number;
  missing: number;
  link: string;
  manual: number;
  problem_id: string | null;
  canonical_id: string | null;
}

interface SnapshotRow {
  id: number;
  file_id: number;
  created_at: number;
  size: number;
  submission_id: number | null;
}

interface CountRow {
  count: number | bigint;
}

interface ResolvedProblem {
  problemId: string;
  canonicalId: string;
}

interface ScanEntry {
  rootHash: string;
  relativePath: string;
  size: number;
  modifiedAt: number;
  guessProblem: ResolvedProblem | null;
}

function hashRoot(root: string): string {
  return createHash('sha256').update(root, 'utf8').digest('hex');
}

function fileKey(rootHash: string, relativePath: string): string {
  return `${rootHash}\u0000${relativePath}`;
}

function normalizeLink(value: string): LinkState {
  switch (value) {
    case 'manual':
      return 'manual';
    case 'auto':
      return 'auto';
    case 'ambiguous':
      return 'ambiguous';
    default:
      return 'none';
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function normalizeOffset(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return Math.trunc(value);
}

function normalizeLimit(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.trunc(value));
}

function sameNumber(value: number | bigint, expected: number): boolean {
  return Number(value) === expected;
}

export class CodeStore {
  constructor(
    private ctx: AppContext,
    private getProblem: (id: string) => ProblemDetails,
  ) {
    this.ensureSchema();
  }

  async scanCode(): Promise<{ files: number; linked: number; ambiguous: number; skipped: number }> {
    const roots = this.ctx.roots();
    let scanned: Awaited<ReturnType<typeof scanRoots>>;
    try {
      scanned = await scanRoots(roots);
    } catch {
      throw new Error('扫描源码失败');
    }

    const entries = new Map<string, ScanEntry>();
    const guessCache = new Map<string, ResolvedProblem | null>();
    const authorizedNow = new Set(this.ctx.roots().map((root) => hashRoot(root)));

    for (const item of scanned.files) {
      const rootIndex = Number(item.rootIndex);
      if (!Number.isInteger(rootIndex) || rootIndex < 0 || rootIndex >= roots.length) {
        throw new Error('扫描结果包含无效的根目录索引');
      }
      const root = roots[rootIndex];
      if (root === undefined) {
        throw new Error('扫描结果包含无效的根目录索引');
      }

      const rootHash = hashRoot(root);
      if (!authorizedNow.has(rootHash)) continue;

      let guessProblem: ResolvedProblem | null = null;
      if (typeof item.guess === 'string' && item.guess.length > 0) {
        if (guessCache.has(item.guess)) {
          guessProblem = guessCache.get(item.guess) ?? null;
        } else {
          guessProblem = this.tryResolveProblem(item.guess);
          guessCache.set(item.guess, guessProblem);
        }
      }

      entries.set(fileKey(rootHash, item.relativePath), {
        rootHash,
        relativePath: item.relativePath,
        size: Number(item.size),
        modifiedAt: Number(item.modifiedAt),
        guessProblem,
      });
    }

    const result = this.transaction(() => {
      const existingRows = this.all<FileRow>(`SELECT ${FILE_COLUMNS} FROM source_file`);
      const existingByKey = new Map<string, FileRow>();
      const manualCanonicals = new Set<string>();

      for (const row of existingRows) {
        existingByKey.set(fileKey(row.root_hash, row.relative_path), row);
        if (Number(row.manual) !== 0 && row.link === 'manual' && row.problem_id !== null) {
          manualCanonicals.add(row.canonical_id ?? row.problem_id);
        }
      }

      const groupCounts = new Map<string, number>();
      for (const entry of entries.values()) {
        const existing = existingByKey.get(fileKey(entry.rootHash, entry.relativePath));
        if (existing && Number(existing.manual) !== 0) continue;
        if (entry.guessProblem === null) continue;
        const canonicalId = entry.guessProblem.canonicalId;
        groupCounts.set(canonicalId, (groupCounts.get(canonicalId) ?? 0) + 1);
      }

      let changed = false;
      let linked = 0;
      let ambiguous = 0;
      const seenKeys = new Set<string>();

      for (const entry of entries.values()) {
        const key = fileKey(entry.rootHash, entry.relativePath);
        seenKeys.add(key);
        const existing = existingByKey.get(key);

        let link: LinkState;
        let problemId: string | null;
        let canonicalId: string | null;

        if (existing && Number(existing.manual) !== 0) {
          // 手动关联和手动解除标记在重复扫描时保持不变。
          link = normalizeLink(existing.link);
          problemId = existing.problem_id;
          canonicalId = existing.canonical_id;
        } else if (entry.guessProblem === null) {
          link = 'none';
          problemId = null;
          canonicalId = null;
        } else {
          const resolved = entry.guessProblem;
          const conflict =
            (groupCounts.get(resolved.canonicalId) ?? 0) > 1 ||
            manualCanonicals.has(resolved.canonicalId);
          if (conflict) {
            link = 'ambiguous';
            problemId = null;
            canonicalId = null;
          } else {
            link = 'auto';
            problemId = resolved.problemId;
            canonicalId = resolved.canonicalId;
          }
        }

        if (link === 'auto' || link === 'manual') linked += 1;
        else if (link === 'ambiguous') ambiguous += 1;

        if (!existing) {
          this.run(
            `INSERT INTO source_file
              (root_hash, relative_path, size, modified_at, missing, link, manual, problem_id, canonical_id)
             VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?)`,
            [entry.rootHash, entry.relativePath, entry.size, entry.modifiedAt, link, problemId, canonicalId],
          );
          changed = true;
          continue;
        }

        if (Number(existing.manual) !== 0) {
          if (
            !sameNumber(existing.size, entry.size) ||
            !sameNumber(existing.modified_at, entry.modifiedAt) ||
            Number(existing.missing) !== 0
          ) {
            this.run(
              'UPDATE source_file SET size = ?, modified_at = ?, missing = 0 WHERE id = ?',
              [entry.size, entry.modifiedAt, existing.id],
            );
            changed = true;
          }
          continue;
        }

        const unchanged =
          sameNumber(existing.size, entry.size) &&
          sameNumber(existing.modified_at, entry.modifiedAt) &&
          Number(existing.missing) === 0 &&
          normalizeLink(existing.link) === link &&
          Number(existing.manual) === 0 &&
          (existing.problem_id ?? null) === problemId &&
          (existing.canonical_id ?? null) === canonicalId;

        if (!unchanged) {
          this.run(
            `UPDATE source_file
             SET size = ?, modified_at = ?, missing = 0, link = ?, manual = 0,
                 problem_id = ?, canonical_id = ?
             WHERE id = ?`,
            [entry.size, entry.modifiedAt, link, problemId, canonicalId, existing.id],
          );
          changed = true;
        }
      }

      // 仅对当前已授权根目录下未出现的旧记录标记 missing；未授权根目录的记录保持原状。
      for (const row of existingRows) {
        if (seenKeys.has(fileKey(row.root_hash, row.relative_path))) continue;
        if (!authorizedNow.has(row.root_hash)) continue;
        if (Number(row.missing) === 0) {
          this.run('UPDATE source_file SET missing = 1 WHERE id = ?', [row.id]);
          changed = true;
        }
      }

      return {
        changed,
        files: entries.size,
        linked,
        ambiguous,
        skipped: Number(scanned.skipped),
      };
    });

    if (result.changed) this.ctx.changed('data');
    return {
      files: result.files,
      linked: result.linked,
      ambiguous: result.ambiguous,
      skipped: result.skipped,
    };
  }

  files(input?: {
    problemId?: string;
    q?: string;
    offset?: number;
    limit?: number;
  }): { total: number; files: SourceFile[] } {
    const indexByHash = this.buildRootIndex(this.ctx.roots());
    const where: string[] = [];
    const params: SqlParam[] = [];

    if (input?.problemId !== undefined) {
      const resolved = this.resolveProblemStrict(input.problemId);
      where.push('canonical_id = ?');
      params.push(resolved.canonicalId);
    }

    const q = input?.q?.trim();
    if (q) {
      where.push("relative_path LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(q)}%`);
    }

    if (indexByHash.size === 0) return { total: 0, files: [] };

    const hashes = [...indexByHash.keys()];
    where.push(`root_hash IN (${hashes.map(() => '?').join(', ')})`);
    params.push(...hashes);

    const whereSql = where.join(' AND ');
    const countRow = this.get<CountRow>(
      `SELECT COUNT(*) AS count FROM source_file WHERE ${whereSql}`,
      params,
    );
    const total = Number(countRow?.count ?? 0);

    const offset = normalizeOffset(input?.offset);
    const limit = normalizeLimit(input?.limit);
    let sql = `SELECT ${FILE_COLUMNS} FROM source_file WHERE ${whereSql} ORDER BY id ASC`;
    const listParams: SqlParam[] = [...params];

    if (limit !== undefined) {
      sql += ' LIMIT ? OFFSET ?';
      listParams.push(limit, offset);
    } else if (offset > 0) {
      sql += ' LIMIT -1 OFFSET ?';
      listParams.push(offset);
    }

    const rows = this.all<FileRow>(sql, listParams);
    const snapshots = this.snapshotsByFileIds(rows.map((row) => Number(row.id)));
    const files: SourceFile[] = [];

    for (const row of rows) {
      const rootIndex = indexByHash.get(row.root_hash);
      if (rootIndex === undefined) continue;
      files.push(this.buildSourceFile(row, rootIndex, snapshots.get(Number(row.id)) ?? []));
    }

    return { total, files };
  }

  linkCode(input: { id: number; problemId: string | null }): SourceFile {
    const current = this.getFileRow(input.id);
    if (!current) throw new Error('源码文件不存在');

    let nextLink: LinkState;
    let nextProblemId: string | null;
    let nextCanonicalId: string | null;

    if (input.problemId === null) {
      nextLink = 'none';
      nextProblemId = null;
      nextCanonicalId = null;
    } else {
      if (typeof input.problemId !== 'string') throw new Error('题目编号无效');
      const resolved = this.resolveProblemStrict(input.problemId);
      nextLink = 'manual';
      nextProblemId = resolved.problemId;
      nextCanonicalId = resolved.canonicalId;
    }

    const changed = this.transaction(() => {
      const row = this.getFileRow(input.id);
      if (!row) throw new Error('源码文件不存在');

      const unchanged =
        Number(row.manual) !== 0 &&
        normalizeLink(row.link) === nextLink &&
        (row.problem_id ?? null) === nextProblemId &&
        (row.canonical_id ?? null) === nextCanonicalId;

      if (unchanged) return false;

      this.run(
        'UPDATE source_file SET link = ?, manual = 1, problem_id = ?, canonical_id = ? WHERE id = ?',
        [nextLink, nextProblemId, nextCanonicalId, row.id],
      );
      return true;
    });

    if (changed) this.ctx.changed('data');
    return this.loadSourceFile(input.id);
  }

  async readCode(input: { id: number; snapshotId?: number }): Promise<{ name: string; text: string }> {
    const row = this.getFileRow(input.id);
    if (!row) throw new Error('源码文件不存在');

    const roots = this.ctx.roots();
    const rootIndex = this.buildRootIndex(roots).get(row.root_hash);
    if (rootIndex === undefined) throw new Error('源码文件所在目录未授权');

    if (input.snapshotId !== undefined) {
      const snapshot = this.get<{ content: string }>(
        'SELECT content FROM source_snapshot WHERE id = ? AND file_id = ?',
        [input.snapshotId, row.id],
      );
      if (!snapshot) throw new Error('源码快照不存在');
      return { name: row.relative_path, text: snapshot.content };
    }

    const text = await this.readLive(roots, rootIndex, row);
    if (!this.buildRootIndex(this.ctx.roots()).has(row.root_hash)) {
      throw new Error('源码文件所在目录未授权');
    }
    return { name: row.relative_path, text };
  }

  async snapshotCode(input: { id: number; submissionId?: number }): Promise<SourceFile> {
    const row = this.getFileRow(input.id);
    if (!row) throw new Error('源码文件不存在');

    const roots = this.ctx.roots();
    const rootIndex = this.buildRootIndex(roots).get(row.root_hash);
    if (rootIndex === undefined) throw new Error('源码文件所在目录未授权');

    const submissionId = input.submissionId ?? null;
    if (submissionId !== null) this.assertSubmissionBelongs(row, submissionId);

    const text = await this.readLive(roots, rootIndex, row);
    const currentRootIndex = this.buildRootIndex(this.ctx.roots()).get(row.root_hash);
    if (currentRootIndex === undefined) throw new Error('源码文件所在目录未授权');

    const createdAt = Math.floor(Date.now() / 1000);
    const size = Buffer.byteLength(text, 'utf8');

    this.transaction(() => {
      this.run(
        `INSERT INTO source_snapshot (file_id, created_at, size, submission_id, content)
         VALUES (?, ?, ?, ?, ?)`,
        [row.id, createdAt, size, submissionId, text],
      );
    });

    this.ctx.changed('data');
    return this.buildSourceFile(row, currentRootIndex, this.snapshotsForFile(row.id));
  }

  deleteCodeSnapshot(input: { id: number }): void {
    this.transaction(() => {
      const snapshot = this.get<{ id: number }>(
        'SELECT id FROM source_snapshot WHERE id = ?',
        [input.id],
      );
      if (!snapshot) throw new Error('源码快照不存在');
      this.run('DELETE FROM source_snapshot WHERE id = ?', [snapshot.id]);
    });
    this.ctx.changed('data');
  }

  private ensureSchema(): void {
    this.ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS source_file (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        root_hash TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        size INTEGER NOT NULL,
        modified_at INTEGER NOT NULL,
        missing INTEGER NOT NULL DEFAULT 0,
        link TEXT NOT NULL DEFAULT 'none',
        manual INTEGER NOT NULL DEFAULT 0,
        problem_id TEXT,
        canonical_id TEXT,
        UNIQUE (root_hash, relative_path)
      );
      CREATE TABLE IF NOT EXISTS source_snapshot (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        size INTEGER NOT NULL,
        submission_id INTEGER,
        content TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS source_file_root_hash_idx ON source_file (root_hash);
      CREATE INDEX IF NOT EXISTS source_file_canonical_id_idx ON source_file (canonical_id);
      CREATE INDEX IF NOT EXISTS source_snapshot_file_id_idx ON source_snapshot (file_id);
    `);
  }

  private buildRootIndex(roots: string[]): Map<string, number> {
    const indexByHash = new Map<string, number>();
    for (let i = 0; i < roots.length; i += 1) {
      const root = roots[i];
      if (root === undefined) continue;
      const hash = hashRoot(root);
      if (!indexByHash.has(hash)) indexByHash.set(hash, i);
    }
    return indexByHash;
  }

  private resolveProblemStrict(id: string): ResolvedProblem {
    const raw = requireProblem(id) as unknown;
    if (!raw || typeof raw !== 'object') throw new Error('题目数据无效');

    const record = raw as {
      id?: unknown;
      canonicalId?: unknown;
      problem?: { id?: unknown; canonicalId?: unknown } | null;
    };
    const problem = record.problem && typeof record.problem === 'object' ? record.problem : record;
    const problemId = typeof problem.id === 'string' ? problem.id : '';
    if (problemId.length === 0) throw new Error('题目数据无效');

    const rawCanonical = typeof problem.canonicalId === 'string' ? problem.canonicalId : '';
    return {
      problemId,
      canonicalId: rawCanonical.length > 0 ? rawCanonical : problemId,
    };
  }

  private tryResolveProblem(id: string): ResolvedProblem | null {
    try {
      return this.resolveProblemStrict(id);
    } catch {
      return null;
    }
  }

  private assertSubmissionBelongs(row: FileRow, submissionId: number): void {
    const link = normalizeLink(row.link);
    const problemId = row.problem_id;
    if ((link !== 'manual' && link !== 'auto') || problemId === null) {
      throw new Error('源码文件尚未关联题目，无法关联提交');
    }

    let details: ProblemDetails;
    try {
      details = this.getProblem(problemId);
    } catch {
      throw new Error('关联的题目不存在或无法读取');
    }

    if (
      !details ||
      !Array.isArray(details.submissions) ||
      !details.submissions.some((item) => item.id === submissionId)
    ) {
      throw new Error('提交与源码文件不属于同一题目');
    }
  }

  private async readLive(roots: string[], rootIndex: number, row: FileRow): Promise<string> {
    try {
      return await readSource(roots, rootIndex, row.relative_path);
    } catch {
      throw new Error('读取源码失败：文件不存在或无法访问');
    }
  }

  private getFileRow(id: number): FileRow | undefined {
    return this.get<FileRow>(`SELECT ${FILE_COLUMNS} FROM source_file WHERE id = ?`, [id]);
  }

  private loadSourceFile(id: number): SourceFile {
    const row = this.getFileRow(id);
    if (!row) throw new Error('源码文件不存在');
    const rootIndex = this.buildRootIndex(this.ctx.roots()).get(row.root_hash) ?? -1;
    return this.buildSourceFile(row, rootIndex, this.snapshotsForFile(row.id));
  }

  private buildSourceFile(row: FileRow, rootIndex: number, snapshots: SnapshotView[]): SourceFile {
    return {
      id: Number(row.id),
      problemId: row.problem_id ?? null,
      relativePath: row.relative_path,
      rootIndex,
      size: Number(row.size),
      modifiedAt: Number(row.modified_at),
      link: normalizeLink(row.link),
      missing: Number(row.missing) !== 0,
      snapshots,
    };
  }

  private mapSnapshot(row: SnapshotRow): SnapshotView {
    return {
      id: Number(row.id),
      createdAt: Number(row.created_at),
      size: Number(row.size),
      submissionId: row.submission_id === null ? null : Number(row.submission_id),
    };
  }

  private snapshotsForFile(fileId: number): SnapshotView[] {
    const rows = this.all<SnapshotRow>(
      `SELECT id, file_id, created_at, size, submission_id
       FROM source_snapshot WHERE file_id = ? ORDER BY id ASC`,
      [fileId],
    );
    return rows.map((row) => this.mapSnapshot(row));
  }

  private snapshotsByFileIds(fileIds: number[]): Map<number, SnapshotView[]> {
    const result = new Map<number, SnapshotView[]>();
    if (fileIds.length === 0) return result;

    const placeholders = fileIds.map(() => '?').join(', ');
    const rows = this.all<SnapshotRow>(
      `SELECT id, file_id, created_at, size, submission_id
       FROM source_snapshot WHERE file_id IN (${placeholders}) ORDER BY id ASC`,
      fileIds,
    );

    for (const row of rows) {
      const fileId = Number(row.file_id);
      const view = this.mapSnapshot(row);
      const list = result.get(fileId);
      if (list) list.push(view);
      else result.set(fileId, [view]);
    }
    return result;
  }

  private transaction<T>(fn: () => T): T {
    this.ctx.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.ctx.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.ctx.db.exec('ROLLBACK');
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error;
    }
  }

  private run(sql: string, params: readonly SqlParam[] = []): void {
    this.ctx.db.prepare(sql).run(...params);
  }

  private get<T>(sql: string, params: readonly SqlParam[] = []): T | undefined {
    return this.ctx.db.prepare(sql).get(...params) as unknown as T | undefined;
  }

  private all<T>(sql: string, params: readonly SqlParam[] = []): T[] {
    return this.ctx.db.prepare(sql).all(...params) as unknown as T[];
  }
}
