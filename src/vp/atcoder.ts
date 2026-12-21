// SPDX-License-Identifier: GPL-3.0-only
import type { Board, Personal } from './domain';

type Obj = Record<string, unknown>;

function fail(): never {
  throw new Error('AtCoder 数据缺失、格式无效或存在歧义');
}

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonnegativeNumber(value: unknown): value is number {
  return finiteNumber(value) && value >= 0;
}

function nonnegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPending(value: unknown): boolean {
  if (!isObj(value)) return false;
  if (value.Pending === true || value.IsPending === true) return true;
  return typeof value.Status === 'string' && value.Status.toLowerCase() === 'pending';
}

function contestData(input: unknown): Obj {
  if (!isObj(input)) return fail();
  if (Array.isArray(input.StandingsData)) return {...input, Standings: input.StandingsData};
  const data = isObj(input.StandingsData) ? input.StandingsData : input;
  if (!Array.isArray(data.TaskInfo) || !Array.isArray(data.Standings)) return fail();
  return data;
}

type Task = { index: string; key: string; max: number; screenName: string };

function parseTasks(data: Obj, contestId: string): Task[] {
  const info = data.TaskInfo;
  if (!Array.isArray(info) || info.length === 0) return fail();

  const tasks: Task[] = [];
  const indices = new Set<string>();
  const screenNames = new Set<string>();

  for (const item of info) {
    if (!isObj(item)) return fail();
    const assignment = item.Assignment;
    const screenName = item.TaskScreenName;
    let rawMax = item.Score;
    if (rawMax == null && typeof screenName === 'string' && Array.isArray(data.Standings)) {
      let best = 0;
      for (const row of data.Standings) {
        const result = row?.TaskResults?.[screenName];
        if (nonnegativeNumber(result?.Score)) best = Math.max(best, result.Score);
      }
      rawMax = best;
    }

    if (
      typeof assignment !== 'string' ||
      !/^(?:[A-Z]|Ex)$/.test(assignment) ||
      typeof screenName !== 'string' ||
      !/^[a-z0-9]+_[a-z0-9]+$/.test(screenName) ||
      !nonnegativeNumber(rawMax) ||

      indices.has(assignment) ||
      screenNames.has(screenName)
    ) {
      return fail();
    }

    indices.add(assignment);
    screenNames.add(screenName);
    tasks.push({
      index: assignment,
      key: `atcoder/${screenName}`,
      max: rawMax / 100,
      screenName,
    });
  }

  if (!tasks.some(task => task.screenName.startsWith(contestId + "_"))) return fail();
  tasks.sort((a, b) => a.index.localeCompare(b.index));
  return tasks;
}

function eligible(row: Obj): boolean {
  if (
    row.IsTeam === true ||
    row.TeamId !== undefined && row.TeamId !== null ||
    row.TeamName !== undefined && row.TeamName !== null ||
    row.IsParticipating === false ||
    row.IsDisqualified === true
  ) {
    return false;
  }
  return typeof row.UserScreenName === 'string' && row.UserScreenName.length > 0;
}

function elapsedSeconds(value: unknown): number {
  if (!nonnegativeNumber(value)) return fail();
  const seconds = Math.floor(value / 1_000_000_000);
  if (!Number.isSafeInteger(seconds)) return fail();
  return seconds;
}

function resultScore(value: unknown): number {
  if (!nonnegativeNumber(value)) return fail();
  return value / 100;
}

function oldRating(row: Obj): number | null {
  if (row.IsRated === false) return null;
  const value = row.OldRating !== undefined ? row.OldRating : row.old_rating;
  if (value === undefined || value === null) return null;
  if (!nonnegativeNumber(value)) return fail();
  return value;
}

function parseResults(results: unknown): Map<string, number> {
  if (!Array.isArray(results)) return fail();
  const map = new Map<string, number>();

  for (const item of results) {
    if (!isObj(item) || typeof item.UserScreenName !== 'string' || item.UserScreenName.length === 0) {
      return fail();
    }
    if (map.has(item.UserScreenName)) return fail();

    const performance = item.Performance;
    if (performance === undefined || performance === null || performance === 0) continue;
    if (!finiteNumber(performance)) return fail();
    if (item.IsRated !== false) map.set(item.UserScreenName, performance < 400 ? Math.round(400*Math.exp((performance-400)/400)) : performance);
  }

  return map;
}

function performanceValue(row: Obj, resultMap?: Map<string, number>): number | null {
  const screenName = row.UserScreenName;
  const fromResults = typeof screenName === 'string' ? resultMap?.get(screenName) : undefined;
  const value = fromResults !== undefined ? fromResults : row.Performance;
  if (value === undefined || value === null || value === 0) return null;
  if (!finiteNumber(value) || value < 0) return fail();
  return value;
}

function taskResult(row: Obj, task: Task): Obj | null {
  const taskResults = row.TaskResults;
  if (!isObj(taskResults)) return fail();
  const value = taskResults[task.screenName];
  if (value === undefined || value === null) return null;
  if (!isObj(value)) return fail();
  return value;
}

function hasPendingTask(row: Obj, tasks: Task[]): boolean {
  if (isPending(row) || isPending(row.TotalResult)) return true;
  for (const task of tasks) {
    const value = taskResult(row, task);
    if (value && isPending(value)) return true;
  }
  return false;
}

function personalFromRow(row: Obj, tasks: Task[]): Personal | null {
  if (hasPendingTask(row, tasks)) return null;
  if (!isObj(row.TotalResult)) return null;

  const total = row.TotalResult;
  if (!nonnegativeNumber(total.Score) || !nonnegativeNumber(total.Elapsed)) return fail();

  const parsedTasks: Personal['tasks'] = [];
  for (const task of tasks) {
    const value = taskResult(row, task);
    if (!value) {
      parsedTasks.push({
        canonicalId: task.key,
        index: task.index,
        accepted: false,
        wrong: 0,
        elapsedSeconds: null,
        score: 0,
      });
      continue;
    }

    if (!nonnegativeNumber(value.Score)) return fail();
    const wrongValue = value.Failure ?? (nonnegativeInteger(value.Count) ? Math.max(0,value.Count - (value.Score > 0 ? 1 : 0)) : 0);
    if (!nonnegativeInteger(wrongValue)) return fail();

    const score = resultScore(value.Score);
    const elapsed = value.Elapsed === undefined || value.Elapsed === null
      ? null
      : elapsedSeconds(value.Elapsed);
    if (score > 0 && elapsed === null) return fail();

    parsedTasks.push({
      canonicalId: task.key,
      index: task.index,
      accepted: score > 0,
      wrong: wrongValue,
      elapsedSeconds: elapsed,
      score,
    });
  }

  return {
    score: resultScore(total.Score),
    penalty: elapsedSeconds(total.Elapsed),
    source: 'standings',
    tasks: parsedTasks,
  };
}

function findOwnRow(data: Obj, account: string): Obj | null {
  const rows = data.Standings;
  if (!Array.isArray(rows)) return fail();
  for (const value of rows) {
    if (!isObj(value)) return fail();
    if (eligible(value) && value.UserScreenName === account) return value;
  }
  return null;
}

export function parseAtBoard(
  input: unknown,
  contestId: string,
  account: string,
  durationSeconds = 6000,
  start = 0,
  results?: unknown,
): Board {
  if (
    typeof contestId !== 'string' ||
    !/^abc\d+$/i.test(contestId) ||
    typeof account !== 'string' ||
    account.length === 0 ||
    !nonnegativeInteger(durationSeconds) ||
    !finiteNumber(start)
  ) {
    return fail();
  }

  const data = contestData(input);
  const tasks = parseTasks(data, contestId.toLowerCase());
  const contestName = data.ContestName ?? contestId.toUpperCase();
  if (typeof contestName !== 'string' || contestName.length === 0) return fail();

  const resultMap = results === undefined ? undefined : parseResults(results);
  const rows = data.Standings;
  if (!Array.isArray(rows)) return fail();

  const field: Board['field'] = [];
  let ownOfficial = false;

  for (const value of rows) {
    if (!isObj(value)) return fail();
    if (!eligible(value)) continue;

    if (value.UserScreenName === account) {
      ownOfficial = true;
      continue;
    }

    if (isPending(value) || isPending(value.TotalResult)) continue;
    if (!isObj(value.TotalResult)) continue;

    const total = value.TotalResult;
    if (!nonnegativeNumber(total.Score) || !nonnegativeNumber(total.Elapsed)) return fail();

    field.push([
      resultScore(total.Score),
      elapsedSeconds(total.Elapsed),
      oldRating(value),
      performanceValue(value, resultMap),
    ]);
  }

  const boardTasks: Board['tasks'] = tasks.map(({ index, key, max }) => ({ index, key, max }));
  const models: Board['models'] = [];

  return {
    platform: 'atcoder',
    contestId: contestId.toLowerCase(),
    name: contestName,
    start,
    durationSeconds,
    format: 'ABC',
    field,
    missedRated: 0,
    ownOfficial,
    tasks: boardTasks,
    models,
  };
}

export function atOwnRow(input: unknown, board: Board, account: string): Personal | null {
  if (
    !isObj(board) ||
    board.platform !== 'atcoder' ||
    typeof account !== 'string' ||
    account.length === 0
  ) {
    return fail();
  }

  const data = contestData(input);
  const tasks = parseTasks(data, board.contestId);
  const row = findOwnRow(data, account);
  if (!row) return null;
  return personalFromRow(row, tasks);
}
