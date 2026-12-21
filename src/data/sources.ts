// SPDX-License-Identifier: GPL-3.0-only
import { constants } from 'node:fs';
import {
  lstat,
  open,
  readdir,
  realpath,
  type FileHandle,
} from 'node:fs/promises';
import * as path from 'node:path';
import { TextDecoder } from 'node:util';
import { fileProblem } from './identity';

export interface Scanned {
  rootIndex: number;
  relativePath: string;
  size: number;
  modifiedAt: number;
  guess: string | null;
}

const MAX_SOURCE_SIZE = 1024 * 1024;

const SOURCE_EXTENSIONS = new Set([
  '.c', '.cc', '.cpp', '.cxx',
  '.h', '.hh', '.hpp', '.hxx',
  '.java', '.py', '.pyw', '.pas', '.pp',
  '.go', '.rs', '.kt', '.kts',
  '.js', '.mjs', '.cjs', '.jsx',
  '.ts', '.mts', '.cts', '.tsx',
  '.cs', '.swift', '.scala', '.vb',
  '.rb', '.php', '.pl', '.lua', '.r',
  '.d', '.nim', '.zig', '.hs', '.ml',
  '.fs', '.fsx', '.dart', '.jl',
]);

const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  'deps',
  'third_party',
  'third-party',
  'dist',
  'build',
  'target',
  '__pycache__',
]);

function isSourceFile(relativePath: string): boolean {
  return SOURCE_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase());
}

function isIgnoredDirectory(name: string): boolean {
  return name.startsWith('.') || IGNORED_DIRECTORIES.has(name.toLowerCase());
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ''
    && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

interface RootScanResult {
  files: Scanned[];
  skipped: number;
}

async function scanRoot(root: string, rootIndex: number): Promise<RootScanResult> {
  const result: RootScanResult = { files: [], skipped: 0 };
  if (typeof root !== 'string' || root.length === 0) {
    return result;
  }

  const rootPath = path.resolve(root);
  let rootStats;
  let canonicalRoot: string;
  try {
    rootStats = await lstat(rootPath);
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
      return result;
    }
    canonicalRoot = await realpath(rootPath);
  } catch {
    return result;
  }

  async function walk(directory: string, relativeDirectory: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((left, right) => {
      if (left.name === right.name) return 0;
      return left.name < right.name ? -1 : 1;
    });

    for (const entry of entries) {
      const name = entry.name;
      const absolutePath = path.join(directory, name);
      const relativePath = relativeDirectory === ''
        ? name
        : `${relativeDirectory}/${name}`;

      let stats;
      try {
        stats = await lstat(absolutePath);
      } catch {
        result.skipped += 1;
        continue;
      }

      if (stats.isSymbolicLink()) {
        result.skipped += 1;
        continue;
      }

      if (stats.isDirectory()) {
        if (isIgnoredDirectory(name)) {
          continue;
        }
        try {
          const canonicalPath = await realpath(absolutePath);
          if (!isInside(canonicalRoot, canonicalPath)) {
            continue;
          }
        } catch {
          continue;
        }
        await walk(absolutePath, relativePath);
        continue;
      }

      if (!stats.isFile() || stats.size > MAX_SOURCE_SIZE || !isSourceFile(relativePath)) {
        result.skipped += 1;
        continue;
      }

      let guess: string | null = null;
      try {
        guess = fileProblem(relativePath)?.id ?? null;
      } catch {
        guess = null;
      }

      result.files.push({
        rootIndex,
        relativePath,
        size: stats.size,
        modifiedAt: Math.floor(stats.mtimeMs / 1000),
        guess,
      });
    }
  }

  await walk(rootPath, '');
  return result;
}

export async function scanRoots(
  roots: string[],
): Promise<{ files: Scanned[]; skipped: number }> {
  if (!Array.isArray(roots)) {
    throw new Error('扫描失败：根目录列表必须是数组');
  }

  const results = await Promise.all(
    roots.map((root, rootIndex) => scanRoot(root, rootIndex)),
  );

  return {
    files: results.flatMap((result) => result.files),
    skipped: results.reduce((total, result) => total + result.skipped, 0),
  };
}

class ReadSourceError extends Error {
  constructor(message: string) {
    super(`读取源码失败：${message}`);
    this.name = 'ReadSourceError';
  }
}

function validateRelativePath(relativePath: string): string[] {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new ReadSourceError('相对路径不能为空');
  }
  if (relativePath.includes('\0')) {
    throw new ReadSourceError('路径包含非法空字符');
  }
  if (relativePath.includes('\\')) {
    throw new ReadSourceError('相对路径必须使用正斜线');
  }
  if (
    path.posix.isAbsolute(relativePath)
    || path.win32.isAbsolute(relativePath)
    || /^[a-zA-Z]:/.test(relativePath)
  ) {
    throw new ReadSourceError('只允许读取授权目录内的相对路径');
  }

  const segments = relativePath.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new ReadSourceError('路径包含穿越或无效片段');
  }
  if (!isSourceFile(relativePath)) {
    throw new ReadSourceError('文件扩展名不属于支持的源码格式');
  }
  for (const directory of segments.slice(0, -1)) {
    if (isIgnoredDirectory(directory)) {
      throw new ReadSourceError('路径包含已排除的目录');
    }
  }

  return segments;
}

function assertTextBytes(data: Buffer): void {
  for (const byte of data) {
    const isControl = byte < 0x20
      && byte !== 0x09
      && byte !== 0x0a
      && byte !== 0x0c
      && byte !== 0x0d;
    if (byte === 0 || byte === 0x7f || isControl) {
      throw new ReadSourceError('文件包含二进制数据或非法控制字符');
    }
  }
}

function decodeSource(data: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // Windows 上保存的竞赛源码可能使用 GB18030。
  }

  try {
    return new TextDecoder('gb18030', { fatal: true }).decode(data);
  } catch {
    throw new ReadSourceError('文件不是有效的 UTF-8 或 GB18030 文本');
  }
}

export async function readSource(
  roots: string[],
  rootIndex: number,
  relativePath: string,
): Promise<string> {
  let handle: FileHandle | undefined;

  try {
    if (!Array.isArray(roots)) {
      throw new ReadSourceError('根目录列表必须是数组');
    }
    if (!Number.isInteger(rootIndex) || rootIndex < 0 || rootIndex >= roots.length) {
      throw new ReadSourceError('根目录索引超出授权范围');
    }

    const root = roots[rootIndex];
    if (typeof root !== 'string' || root.length === 0) {
      throw new ReadSourceError('授权根目录无效');
    }
    const segments = validateRelativePath(relativePath);
    const rootPath = path.resolve(root);
    const candidatePath = path.resolve(rootPath, ...segments);
    if (!isInside(rootPath, candidatePath)) {
      throw new ReadSourceError('路径超出授权根目录');
    }

    let rootStats;
    let canonicalRoot: string;
    try {
      rootStats = await lstat(rootPath);
      canonicalRoot = await realpath(rootPath);
    } catch {
      throw new ReadSourceError('授权根目录不存在或无法访问');
    }
    if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
      throw new ReadSourceError('授权根目录必须是普通目录，不能是符号链接');
    }

    let currentDirectory = rootPath;
    for (const segment of segments.slice(0, -1)) {
      currentDirectory = path.join(currentDirectory, segment);
      let directoryStats;
      try {
        directoryStats = await lstat(currentDirectory);
      } catch {
        throw new ReadSourceError('目录不存在或无法访问');
      }
      if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
        throw new ReadSourceError('路径中的目录不能是符号链接或非普通目录');
      }
    }

    let fileStats;
    try {
      fileStats = await lstat(candidatePath);
    } catch {
      throw new ReadSourceError('文件不存在或无法访问');
    }
    if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
      throw new ReadSourceError('目标必须是普通源码文件，不能是符号链接');
    }
    if (fileStats.size > MAX_SOURCE_SIZE) {
      throw new ReadSourceError('文件超过 1 MiB 大小限制');
    }

    let canonicalFile: string;
    try {
      canonicalFile = await realpath(candidatePath);
    } catch {
      throw new ReadSourceError('无法确认文件的规范路径');
    }
    if (!isInside(canonicalRoot, canonicalFile)) {
      throw new ReadSourceError('文件的真实路径超出授权根目录');
    }

    const noFollow = constants.O_NOFOLLOW ?? 0;
    try {
      handle = await open(candidatePath, constants.O_RDONLY | noFollow);
    } catch {
      throw new ReadSourceError('文件无法以只读方式安全打开');
    }

    const openedStats = await handle.stat();
    if (!openedStats.isFile()) {
      throw new ReadSourceError('打开的目标不是普通文件');
    }
    if (openedStats.size > MAX_SOURCE_SIZE) {
      throw new ReadSourceError('文件超过 1 MiB 大小限制');
    }
    if (openedStats.dev !== fileStats.dev || openedStats.ino !== fileStats.ino) {
      throw new ReadSourceError('文件在安全检查期间发生变化，请重试');
    }

    const verifiedPath = await realpath(candidatePath);
    const verifiedStats = await lstat(candidatePath);
    if (!isInside(canonicalRoot, verifiedPath) || verifiedStats.isSymbolicLink()) {
      throw new ReadSourceError('文件在打开后未通过授权边界检查');
    }
    if (verifiedStats.dev !== openedStats.dev || verifiedStats.ino !== openedStats.ino) {
      throw new ReadSourceError('文件在读取期间被替换，请重试');
    }

    const data = await handle.readFile();
    if (data.length > MAX_SOURCE_SIZE) {
      throw new ReadSourceError('文件超过 1 MiB 大小限制');
    }
    assertTextBytes(data);
    return decodeSource(data);
  } catch (error) {
    if (error instanceof ReadSourceError) {
      throw error;
    }
    throw new ReadSourceError('文件不存在、无权限或读取失败');
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch {
        // 只读句柄关闭失败不改变读取结果。
      }
    }
  }
}
