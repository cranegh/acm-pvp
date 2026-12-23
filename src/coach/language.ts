// SPDX-License-Identifier: GPL-3.0-only
import { parseProblem } from '../data/identity'
import { canonicalTag, TAG_SYNONYM_GROUPS } from './tags'

const topicAliases = TAG_SYNONYM_GROUPS.flatMap(group => group.tags)
  .filter(t => !['图', '树', '模拟', '交互', '前缀', '后缀', '堆', '栈', '搜索', '计数'].includes(t))
  .sort((a,b) => b.length-a.length)
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const topicPattern = new RegExp(
  topicAliases.map(t => /^[a-z0-9]+$/i.test(t) ? '\\b' + escape(t) + '\\b' : escape(t)).join('|'), 'gi'
)
export function mentionedTopics(text: string) {
  return [...new Set((text.match(topicPattern) || []).map(canonicalTag))]
}

const CLAUSE_SPLIT = /[，。！？；：,.!?;:—…\n]+/
const END = '(?:(?:这[个条段次轮题道句事]|本[轮次题]|它们|它)?[了啦呀啊吧哈哦呢吗]{0,2})?$'
const VERB = `(?:记录|保存|存档|归档|提炼|沉淀|留档|留存|入库|落盘|记住|记下|记[入到进在成](?!.{0,3}(?:答案|代码|注释|草稿|公式|数组|变量|题解|题目|程序|输出|输入|样例))|记(?:新|这次的?)?卡点|记一笔|存[入到进盘着]|存下(?:来)?|记${END}|存${END})`
const OBJ_VERB = `(?:写入|写[入进到]|更新|加入|放[入进]|添加)[^不别]{0,10}(?:记忆|笔记|档案|记录|错题|卡点|知识库)`
const ACTION = `(?:${VERB}|${OBJ_VERB})`
const STRONG_RE = new RegExp(`(?:请勿|切勿|勿|禁止|不许|不准|不要|别|不用|不必|不需要|无需|无须|不希望|不想|不愿|拒绝).{0,16}?${ACTION}`)
const BARE_RE = new RegExp(`不(?:被|再|予|做|作|进行)?${ACTION}`)
const EXPLICIT_BARE_RE = new RegExp(`(?:请勿|切勿|勿|禁止|不许|不准|不要|别|不用|不必|不需要|无需|无须|不希望|不想|不愿|拒绝).{0,16}?记(?![录入忆得着错下到进在成新卡一])`)

export function declinesRecording(text: string): boolean {
  if (!text) return false
  if (/仅本次对话|只聊聊|只聊不存|不要留下.{0,6}(?:记录|记忆)/.test(text)) return true
  return text.replace(/[^\S\n]+/g, '').split(CLAUSE_SPLIT).some((clause) => {
    if (!clause) return false
    const cleaned = clause
      .replace(/(?:不用|无需|不必|不需要)(?:再|额外|单独)?(?:保存|记录)(?:中间(?:结果|变量|状态|值)|临时变量|状态数组|前缀和|下标|索引)/g, '')
      .replace(/(?:要不要|需不需要|用不用)/g, '')
      .replace(/(?:不要|别|请勿|切勿|勿|不用|不必|无需|无须|不能|不许|不准).{0,6}?忘(?:记|了|掉|却)/g, '')
      .replace(/(?:不要|别|不能|不许|不准|不是|并非)不(?=(?:记|存|提炼|归档|要|想|愿|用|必))/g, '')
      .replace(/(?:为什么|为啥|怎么|凭啥|如果|若|要是|倘若|假如|假设|万一)不/g, '')
    return STRONG_RE.test(cleaned) || BARE_RE.test(cleaned) || EXPLICIT_BARE_RE.test(cleaned)
  })
}

export function explicitProblems(text: string): string[] {
  // Match complete links and platform IDs before bare aliases. A mirror and its
  // original are one reference, even when the user names both in the same turn.
  const tokens = /https?:\/\/[^\s\u0080-\uFFFF<>()"']+|(?<![a-z0-9_/])(?:(?:codeforces|atcoder|luogu)\/[a-z0-9_-]+|(?:at_)?(?:abc|arc|agc|ahc)\s*\d{1,4}[- _]?[a-z]{1,2}\d?|(?:at_|dp_|typical90_|practice_)[a-z0-9_-]+|(?:cf\s*[-:]?\s*)?\d{1,9}\s*[a-z]\d?|(?:p|b|u|t|sp|uva|loj|qoj|gym)\s*\d{3,10})(?![a-z0-9_])/gi
  const ids = new Map<string, string>()
  for (const raw of text.match(tokens) ?? []) {
    if (/^\d+\s*[hm]$/.test(raw)) continue
    const token = raw.replace(/[.!,?;:]+$/, '').replace(/\s+/g, '').replace(/^cf[-:]/i,'cf')
    const parsed = parseProblem(token)
    if (!parsed) continue
    const prior = ids.get(parsed.canonicalId)
    if (!prior || prior === parsed.canonicalId) ids.set(parsed.canonicalId, parsed.id)
  }
  return [...ids.values()]
}
