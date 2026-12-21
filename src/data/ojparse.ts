// SPDX-License-Identifier: GPL-3.0-only
/**
 * 公开竞赛提交记录归一化模块。
 *
 * 设计约定：
 * - 所有解析函数都是纯函数：只读取原始数据，不修改入参，也不访问网络或全局状态。
 * - 提交记录不属于指定用户，或属于 Codeforces 队伍提交时，返回 null。
 * - 记录本身结构不合法（不是对象、缺少必要标识等）时抛出中文错误，
 *   不猜测、不补造字段。
 * - 尚未得出最终判定的记录统一归一为 TESTING。
 * - 题号格式：Codeforces 为 1921D，AtCoder 为 abc300_d，洛谷为 P1001。
 */

export interface RecordRow {
  platform: 'codeforces' | 'atcoder' | 'luogu';
  externalId: string;
  /** 题号，例如 1921D、abc300_d、P1001。 */
  key: string;
  contestId: string | null;
  title: string;
  /** 该次提交的页面链接。 */
  url: string;
  tags: string[];
  difficulty: number | null;
  verdict: string;
  language: string;
  /** Unix 秒级时间戳。 */
  submittedAt: number;
  participantType: string | null;
  startTimeSeconds: number | null;
  relativeTimeSeconds: number | null;
}

type PlainObject = Record<string, unknown>;

function fail(message: string): never {
  throw new Error(message);
}

function isPlainObject(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 校验并清理 handle 参数。 */
function requireHandle(handle: unknown, platform: string): string {
  if (typeof handle !== 'string' || handle.trim() === '') {
    fail(`${platform}参数错误：handle 必须是非空字符串`);
  }
  return handle.trim();
}

/** Codeforces handle 不区分大小写。 */
function sameCFHandle(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** 将字符串、数字或 bigint 形式的标识统一为非空字符串。 */
function asNonEmptyString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return null;
}

function requireId(value: unknown, message: string): string {
  const id = asNonEmptyString(value);
  if (id === null) {
    fail(message);
  }
  return id;
}

function readText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function optionalText(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** 读取有限数字，同时兼容数字字符串。 */
function readNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readNonNegativeNumber(value: unknown): number | null {
  const parsed = readNumber(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

/** 统一为 Unix 秒；兼容毫秒时间戳，避免把毫秒原样写入 submittedAt。 */
function readUnixSeconds(value: unknown): number | null {
  const parsed = readNumber(value);
  if (parsed === null || parsed < 0) {
    return null;
  }
  const seconds = parsed >= 1e12 ? parsed / 1000 : parsed;
  const floored = Math.floor(seconds);
  return Number.isFinite(floored) && floored >= 0 ? floored : null;
}

/** 读取难度：只接受非负有限数字；缺失、null 或非法值返回 null。 */
function readDifficulty(value: unknown): number | null {
  return readNonNegativeNumber(value);
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.filter((item): item is string => typeof item === 'string');
}

/** 依次尝试多个候选字段，返回第一个字符串数组；都没有时返回空数组。 */
function readTags(...candidates: readonly unknown[]): string[] {
  for (const candidate of candidates) {
    const tags = readStringArray(candidate);
    if (tags !== null) {
      return tags;
    }
  }
  return [];
}

const CF_VERDICT_MAP: Readonly<Record<string, string>> = {
  OK: 'AC',
  WRONG_ANSWER: 'WA',
  TIME_LIMIT_EXCEEDED: 'TLE',
  MEMORY_LIMIT_EXCEEDED: 'MLE',
  RUNTIME_ERROR: 'RE',
  COMPILATION_ERROR: 'CE',
  PRESENTATION_ERROR: 'PE',
  IDLENESS_LIMIT_EXCEEDED: 'TLE',
  SECURITY_VIOLATED: 'RE',
  CRASHED: 'RE',
  INPUT_VALIDATION_FAILED: 'RE',
  CHALLENGE_FAILED: 'WA',
  SKIPPED: 'SKIPPED',
  REJECTED: 'REJECTED',
  FAILED: 'WA',
  TESTING: 'TESTING',
};

function normalizeCFVerdict(value: unknown): string {
  if (typeof value !== 'string') {
    return 'TESTING';
  }
  const code = value.trim().toUpperCase();
  if (code === '' || code === 'TESTING' || code === 'PENDING') {
    return 'TESTING';
  }
  return CF_VERDICT_MAP[code] ?? code;
}

/**
 * 解析 Codeforces user.status 的一条提交。
 *
 * - 只接受 author.members 中唯一成员 handle 与参数一致的记录。
 * - 队伍提交（有 teamId/teamName、成员多于一人或 participantType 为 TEAM）返回 null。
 * - 虚拟赛提交会被保留，并读取 participantType、startTimeSeconds、relativeTimeSeconds；
 *   如果虚拟赛记录缺少 relativeTimeSeconds，则用提交时间减去虚拟赛开始时间推导。
 */
export function parseCF(raw: unknown, handle: string): RecordRow | null {
  const targetHandle = requireHandle(handle, 'Codeforces ');
  if (!isPlainObject(raw)) {
    fail('Codeforces 提交记录无效：应为对象');
  }

  const author = raw.author;
  if (!isPlainObject(author)) {
    fail('Codeforces 提交记录无效：缺少 author 对象');
  }

  const members = author.members;
  if (!Array.isArray(members) || members.length === 0) {
    fail('Codeforces 提交记录无效：缺少 author.members');
  }

  // 先排除队伍提交，再判断是否是目标用户，避免把队伍成绩算到个人头上。
  const teamId = author.teamId;
  const teamName = author.teamName;
  const participantTypeRaw =
    optionalText(author.participantType) ?? optionalText(raw.participantType);
  // 某些接口会把非队伍的 teamId 序列化为 0；只有正数或非空字符串才视为队伍标识。
  const hasTeamId =
    (typeof teamId === 'number' && Number.isFinite(teamId) && teamId > 0) ||
    (typeof teamId === 'string' &&
      teamId.trim() !== '' &&
      teamId.trim() !== '0');
  const hasTeamName = optionalText(teamName) !== null;
  const isTeam =
    members.length > 1 ||
    hasTeamId ||
    hasTeamName ||
    participantTypeRaw?.toUpperCase() === 'TEAM';
  if (isTeam) {
    return null;
  }

  const member = members[0];
  if (!isPlainObject(member)) {
    fail('Codeforces 提交记录无效：author.members 中存在非对象成员');
  }
  const authorHandle = asNonEmptyString(member.handle);
  if (authorHandle === null) {
    fail('Codeforces 提交记录无效：缺少 author.members[0].handle');
  }
  if (!sameCFHandle(authorHandle, targetHandle)) {
    return null;
  }

  const problem = raw.problem;
  if (!isPlainObject(problem)) {
    fail('Codeforces 提交记录无效：缺少 problem 对象');
  }

  const externalId = requireId(
    raw.id ?? raw.submissionId,
    'Codeforces 提交记录无效：缺少提交 id',
  );

  const rawIndex = asNonEmptyString(problem.index) ?? asNonEmptyString(raw.index);
  if (rawIndex === null) {
    fail('Codeforces 提交记录无效：缺少题目 index');
  }
  // Codeforces 题目序号大写（A、B、D1 等）。
  const index = rawIndex.toUpperCase();

  const contestIdSource =
    asNonEmptyString(raw.contestId) ??
    asNonEmptyString(problem.contestId) ??
    asNonEmptyString(author.contestId);
  if (contestIdSource === null) {
    fail('Codeforces 提交记录无效：缺少 contestId');
  }
  const contestId = contestIdSource;

  const submittedAt = readUnixSeconds(raw.creationTimeSeconds);
  if (submittedAt === null) {
    fail('Codeforces 提交记录无效：creationTimeSeconds 不是合法的 Unix 秒');
  }

  const title = readText(problem.name) || readText(raw.title) || '';
  const language =
    readText(raw.programmingLanguage) || readText(raw.language) || '';

  const participantType = participantTypeRaw;
  let startTimeSeconds = readNonNegativeNumber(
    author.startTimeSeconds ?? raw.startTimeSeconds,
  );
  let relativeTimeSeconds = readNumber(raw.relativeTimeSeconds);
  if (
    relativeTimeSeconds === null &&
    participantType?.toUpperCase() === 'VIRTUAL' &&
    startTimeSeconds !== null
  ) {
    relativeTimeSeconds = submittedAt - startTimeSeconds;
  }

  if (participantType === 'VIRTUAL' && startTimeSeconds === null && relativeTimeSeconds !== null && relativeTimeSeconds >= 0 && relativeTimeSeconds < 86400) {
    startTimeSeconds = submittedAt - relativeTimeSeconds
  }

  // 100000 及以上的 contestId 是 Codeforces Gym，页面路径为 /gym/。
  const numericContestId = /^\d+$/.test(contestId) ? Number(contestId) : Number.NaN;
  const contestPath =
    Number.isFinite(numericContestId) && numericContestId >= 100000 ? 'gym' : 'contest';

  return {
    platform: 'codeforces',
    externalId,
    key: `${contestId}${index}`,
    contestId,
    title,
    url: `https://codeforces.com/${contestPath}/${contestId}/submission/${externalId}`,
    tags: readTags(problem.tags, raw.tags),
    difficulty: readDifficulty(problem.rating ?? raw.rating),
    verdict: normalizeCFVerdict(raw.verdict),
    language,
    submittedAt,
    participantType,
    startTimeSeconds,
    relativeTimeSeconds,
  };
}

const AT_VERDICT_MAP: Readonly<Record<string, string>> = {
  AC: 'AC',
  ACCEPTED: 'AC',
  WA: 'WA',
  WRONG_ANSWER: 'WA',
  TLE: 'TLE',
  TIME_LIMIT_EXCEEDED: 'TLE',
  MLE: 'MLE',
  MEMORY_LIMIT_EXCEEDED: 'MLE',
  RE: 'RE',
  RUNTIME_ERROR: 'RE',
  CE: 'CE',
  COMPILE_ERROR: 'CE',
  COMPILATION_ERROR: 'CE',
  QLE: 'QLE',
  OLE: 'OLE',
  IE: 'IE',
};

const AT_PENDING_RESULTS = new Set([
  '',
  'WJ',
  'WR',
  'TESTING',
  'PENDING',
  'WAITING',
  'JUDGING',
  'QUEUED',
  'RUNNING',
]);

function normalizeATVerdict(value: unknown): string {
  if (typeof value !== 'string') {
    return 'TESTING';
  }
  const code = value.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (AT_PENDING_RESULTS.has(code)) {
    return 'TESTING';
  }
  return AT_VERDICT_MAP[code] ?? code;
}

/**
 * 解析 kenkoooo atcoder-api v3 的 user/submissions 单条记录。
 *
 * kenkoooo 的提交记录本身不含题目标题、难度与标签；这些字段缺失时保持空值，
 * 不从题号反推标题或难度。若调用方传入的扩展数据中带有这些字段，则正常读取。
 */
export function parseAT(raw: unknown, handle: string): RecordRow | null {
  const targetHandle = requireHandle(handle, 'AtCoder ');
  if (!isPlainObject(raw)) {
    fail('AtCoder 提交记录无效：应为对象');
  }

  const userId = asNonEmptyString(raw.user_id);
  if (userId === null) {
    fail('AtCoder 提交记录无效：缺少 user_id');
  }
  // AtCoder 的 user_id 按原始值精确匹配。
  if (userId !== targetHandle) {
    return null;
  }

  const externalId = requireId(
    raw.id ?? raw.submission_id,
    'AtCoder 提交记录无效：缺少提交 id',
  );

  const rawProblemId =
    asNonEmptyString(raw.problem_id) ?? asNonEmptyString(raw.problemId);
  if (rawProblemId === null) {
    fail('AtCoder 提交记录无效：缺少 problem_id');
  }
  // AtCoder 题号统一为小写形式，例如 abc300_d。
  const key = rawProblemId.toLowerCase();

  const contestId =
    asNonEmptyString(raw.contest_id) ?? asNonEmptyString(raw.contestId);
  if (contestId === null) {
    fail('AtCoder 提交记录无效：缺少 contest_id');
  }

  const submittedAt = readUnixSeconds(raw.epoch_second ?? raw.epochSecond);
  if (submittedAt === null) {
    fail('AtCoder 提交记录无效：epoch_second 不是合法的 Unix 秒');
  }

  const problemObject = isPlainObject(raw.problem) ? raw.problem : null;
  const title =
    readText(raw.title) ||
    readText(raw.problem_title) ||
    readText(problemObject?.title) ||
    readText(problemObject?.name) ||
    '';
  const language =
    readText(raw.language) || readText(raw.programmingLanguage) || '';

  return {
    platform: 'atcoder',
    externalId,
    key,
    contestId,
    title,
    url: `https://atcoder.jp/contests/${contestId}/submissions/${externalId}`,
    tags: readTags(raw.tags, problemObject?.tags),
    difficulty: readDifficulty(raw.difficulty ?? problemObject?.difficulty),
    verdict: normalizeATVerdict(raw.result ?? raw.verdict),
    language,
    submittedAt,
    participantType: null,
    startTimeSeconds: null,
    relativeTimeSeconds: null,
  };
}

// Luogu Lentille status values as in ICPC Workbench 5e126d1 server/src/adapters/luogu.ts.
const LUGUO_STATUS_MAP: Readonly<Record<number,string>> = {
  [-1]:'TESTING', 0:'TESTING', 1:'TESTING', 2:'CE', 3:'OLE', 4:'MLE',
  5:'TLE', 6:'WA', 7:'RE', 11:'UNKNOWN', 12:'AC', 13:'WA', 14:'WA',
};

const LUGUO_STATUS_NAME_MAP: Readonly<Record<string, string>> = {
  AC: 'AC',
  ACCEPTED: 'AC',
  WA: 'WA',
  WRONG_ANSWER: 'WA',
  WRONGANSWER: 'WA',
  TLE: 'TLE',
  TIME_LIMIT_EXCEEDED: 'TLE',
  TIMELIMITEXCEEDED: 'TLE',
  MLE: 'MLE',
  MEMORY_LIMIT_EXCEEDED: 'MLE',
  OLE: 'OLE',
  OUTPUT_LIMIT_EXCEEDED: 'OLE',
  RE: 'RE',
  RUNTIME_ERROR: 'RE',
  CE: 'CE',
  COMPILE_ERROR: 'CE',
  COMPILATION_ERROR: 'CE',
  WAITING: 'TESTING',
  JUDGING: 'TESTING',
  COMPILING: 'TESTING',
  PENDING: 'TESTING',
  TESTING: 'TESTING',
  QUEUED: 'TESTING',
  RUNNING: 'TESTING',
  UNKNOWN_ERROR: 'UNKNOWN',
  UKE: 'UNKNOWN',
};

function normalizeLuoguVerdict(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return 'TESTING';
  }

  // 洛谷接口通常返回数字状态码；也兼容数字字符串和英文状态名。
  if (typeof value === 'number' && Number.isFinite(value)) {
    const status = Math.trunc(value);
    return LUGUO_STATUS_MAP[status] ?? 'UNKNOWN';
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return 'TESTING';
    }
    if (/^\d+$/.test(trimmed)) {
      const status = Number(trimmed);
      return LUGUO_STATUS_MAP[status] ?? 'UNKNOWN';
    }
    const code = trimmed.toUpperCase().replace(/[\s-]+/g, '_');
    return LUGUO_STATUS_NAME_MAP[code] ?? code;
  }

  return 'TESTING';
}

// A numeric language ID is not a version number. Retain it when the site omits the name.
function normalizeLuoguLanguage(value:unknown) {
  const text = asNonEmptyString(value) ?? ''
  return /^\d+$/.test(text) ? '语言 #' + text : text
}

/** 洛谷题号：数字题号补 P 前缀；小写单字母前缀统一为大写。 */
function normalizeLuoguProblemId(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '') {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    return `P${trimmed}`;
  }
  if (/^[a-z]\d/i.test(trimmed)) {
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  }
  return trimmed;
}

/**
 * 解析洛谷 record list 的一条提交。
 *
 * 兼容 problem 为对象/字符串/数字，user 为对象/字符串，以及 submitTime、
 * 数字状态码、数字语言编号、数字题号和数字难度。用户不匹配时返回 null。
 */
export function parseLuogu(raw: unknown, handle: string): RecordRow | null {
  const targetHandle = requireHandle(handle, '洛谷');
  if (!isPlainObject(raw)) {
    fail('洛谷提交记录无效：应为对象');
  }

  const userRaw = raw.user;
  let userName: string | null = null;
  let userUid: string | null = null;
  if (isPlainObject(userRaw)) {
    userName =
      asNonEmptyString(userRaw.name) ??
      asNonEmptyString(userRaw.username) ??
      asNonEmptyString(userRaw.handle);
    userUid =
      asNonEmptyString(userRaw.uid) ?? asNonEmptyString(userRaw.id);
  } else {
    userName =
      asNonEmptyString(userRaw) ??
      asNonEmptyString(raw.userName) ??
      asNonEmptyString(raw.username);
    userUid = asNonEmptyString(raw.uid);
  }

  if (userUid !== null && userUid !== targetHandle) return null
  if (userUid === null && userName !== null && userName !== targetHandle) return null
  // A current-user record request may omit the user object entirely.
  const externalId = requireId(
    raw.id ?? raw.rid ?? raw.recordId,
    '洛谷提交记录无效：缺少记录 id',
  );

  const problemRaw = raw.problem;
  const problemObject = isPlainObject(problemRaw) ? problemRaw : null;

  let pidSource: unknown = null;
  let title = '';
  let difficulty: number | null = null;
  let problemTags: unknown = undefined;

  if (problemObject !== null) {
    pidSource =
      problemObject.pid ??
      problemObject.id ??
      problemObject.problemId ??
      problemObject.problem_id;
    title = readText(problemObject.title) ?? readText(problemObject.name) ?? '';
    difficulty = readDifficulty(problemObject.difficulty);
    problemTags = problemObject.tags;
  } else if (
    typeof problemRaw === 'string' ||
    typeof problemRaw === 'number' ||
    typeof problemRaw === 'bigint'
  ) {
    pidSource = problemRaw;
  }

  if (pidSource === null || pidSource === undefined) {
    pidSource = raw.pid ?? raw.problemId ?? raw.problem_id;
  }

  const rawPid = asNonEmptyString(pidSource);
  if (rawPid === null) {
    fail('洛谷提交记录无效：缺少题号');
  }
  const key = normalizeLuoguProblemId(rawPid);
  if (key === null) {
    fail('洛谷提交记录无效：题号不能为空');
  }

  title = title || readText(raw.title) || '';
  if (difficulty === null) {
    difficulty = readDifficulty(raw.difficulty);
  }

  const submittedAt = readUnixSeconds(
    raw.submitTime ?? raw.submit_time ?? raw.submittedAt,
  );
  if (submittedAt === null) {
    fail('洛谷提交记录无效：submitTime 不是合法的 Unix 秒');
  }

  // contest 可能是 null、对象 { id, name } 或直接的数字/字符串。
  const contestRaw = raw.contest;
  let contestId: string | null = null;
  if (isPlainObject(contestRaw)) {
    contestId =
      asNonEmptyString(contestRaw.id) ??
      asNonEmptyString(contestRaw.contestId);
  } else {
    contestId = asNonEmptyString(contestRaw);
  }
  contestId =
    contestId ??
    asNonEmptyString(raw.contestId) ??
    asNonEmptyString(raw.contest_id);

  return {
    platform: 'luogu',
    externalId,
    key,
    contestId,
    title,
    url: `https://www.luogu.com.cn/record/${externalId}`,
    tags: readTags(problemTags, raw.tags),
    difficulty,
    verdict: normalizeLuoguVerdict(raw.status ?? raw.verdict),
    language: normalizeLuoguLanguage(raw.language ?? raw.lang),
    submittedAt,
    participantType: null,
    startTimeSeconds: null,
    relativeTimeSeconds: null,
  };
}

/** 从嵌套对象中按路径安全取值；路径中任一层不是对象时返回 undefined。 */
function getPath(root: unknown, path: readonly string[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (!isPlainObject(current)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

// Read only known result arrays. A login response containing some unrelated empty
// array must not be misreported as a successful sync with zero submissions.
export function extractLuogu(input:unknown):unknown[] {
  if (!isPlainObject(input) || ![0,200].includes(Number(input.status ?? input.code ?? 200))) {
    throw new Error('洛谷没有返回提交记录，请检查 UID 和登录状态。')
  }
  for (const key of ['data','currentData','content','']) {
    const result=getPath(input,[...(key?[key]:[]),'records','result'])
    if (Array.isArray(result)) return result
  }
  throw new Error('没有找到洛谷提交列表，请更新登录 Cookie。')
}
