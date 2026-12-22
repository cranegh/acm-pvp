import type { Assistance, DataSnapshot, PracticeOutcome } from '../data/api'
import { parseProblem } from '../data/identity'
import type { Platform } from '../shared/types'
import { reviewDate } from './schedule'
import { canonicalTag, TAG_SYNONYM_GROUPS } from './tags'

/** Local extraction deliberately does not turn an OJ verdict into an explanation. */
const numbers = '零〇一二两三四五六七八九十百'
const quantity = '[0-9]+(?:\\.[0-9]+)?|[' + numbers + ']+'
const hours = new RegExp('(' + quantity + ')\\s*个?\\s*(半)?\\s*(?:小时|钟头|h(?:ours?)?\\b)\\s*(半)?', 'i')
const minutes = new RegExp('(' + quantity + ')\\s*(?:分钟|分(?:钟)?(?=钟|才|多|都|没|了|内|后|$)|min(?:utes?)?\\b)', 'i')

function numeral(raw?: string): number {
  if (!raw) return 0
  if (Number.isFinite(Number(raw))) return Number(raw)
  const value = (char: string) => '零一二三四五六七八九'.indexOf(char.replace('两', '二').replace('〇', '零'))
  const hundred = raw.indexOf('百')
  if (hundred >= 0) return (hundred ? value(raw[0]) : 1) * 100 + numeral(raw.slice(hundred + 1))
  const tens = raw.indexOf('十')
  if (tens >= 0) return (tens ? value(raw[0]) : 1) * 10 + numeral(raw.slice(tens + 1))
  return Number([...raw].map(value).join(''))
}

export function durationMinutes(text: string): number | null {
  const h = text.match(hours)
  const m = text.match(minutes)
  const whole = numeral(h?.[1]) * 60 + numeral(m?.[1])
  const half = /半个?小时|半个?钟头/.test(text) || h?.[2] || h?.[3] ? 30 : 0
  const result = Math.round(whole + half)
  return result > 0 && result <= 24 * 60 ? result : null
}

const negated = /(?:没有|没|不是|并非|并未|未|从未|不需要|不想|不要|无需|不用|避免|没再|没用|不靠|无须|不打算)(?:再|去|靠|借助|用|看|了|读|问|过|到|有|任何|出现|发生|提示|用到|再出现|出现过|点开|参照|翻|打开|借助过|看过|参考|看了)?[\s的]*$/
function positive(text: string, re: RegExp) {
  return [...text.matchAll(new RegExp(re.source, re.flags + 'g'))]
    .some(m => !negated.test(text.slice(Math.max(0, m.index! - 12), m.index)))
}

export function reflectionDetails(text: string) {
  let assistance: Assistance = 'unknown'
  if (positive(text, /(?:看|翻|读|参考|用|抄|借助|点开|听|靠|搜)(?:了|过|完|着)?(?:下|一下|一眼|别人的|个|了|官方|一遍|[一两二三四五六七八九十0-9]+(?:篇|遍|次)|部分|了下)*\s*(?:题解|讲解|题目解析|答案|标准解|标程|editorial)/i)) assistance = 'editorial'
  else if (positive(text, /(?:看|问|要|用|有|靠|给|借助|读)(?:了|过|点|一点|个|下|了一下|了点|到|朋友的|同学的|AI的|教练的|别人的)*\s*(?:提示|思路提示|方向提示|hint)|(?:问了|靠|参考了)(?:AI|GPT|队友)/i)) assistance = 'hint'
  else if (positive(text, /独立(?:过|完成|解|AC|解决|写|做|通过)|自己(?:想|写|做|解|推)(?:出|到|的|了|过)|靠自己|完全独立|无辅助/i)) assistance = 'independent'
  let outcome: PracticeOutcome = 'unknown'
  if (/没(?:有|能|写)?(?:思路|头绪|想出|想到怎么|做出|做对|解出|做完|AC|通过|过)|不会做|写不出|做不出|还(?:是|在)?(?:WA|卡)|放弃|卡住了|一直错|过不了|没交|没提交/i.test(text)) outcome = 'stuck'
  if (positive(text, /(?:终于|才|已|这才|结果|最后|一发|一次|自己|独立|成功|然后|就|后|搞定|现在)(?:是|就|了|才|也|还是|总算|提交就|遂|总算是)*\s*(?:AC|过|通过|做对|做出|解出|写对)|做对了|独立完成|解出来了|(?:才|终于)写出来|(?<!看|错|读|听|试|练|学|见|想|提|做)过了(?:这题|这道|$|[！。，、!,.\s])|通过了|AC了|AC\s*$/i)) outcome = 'solved'
  if (outcome === 'unknown' && /见过|看过这题|读过题|提前看/.test(text)) outcome = 'seen'
  if (outcome === 'unknown' && /卡|想了|错|写了|试了|做了|需要|WA|RE\b|TLE|MLE|调试|死循环/i.test(text)) outcome = 'attempted'
  const minutes = durationMinutes(text)
  return { minutes, assistance, outcome }
}

/** These labels are suggestions inferred from a user's words. Store only the original evidence. */
export const patterns = [
  {name:'二分边界', rule:/区间(?:最后)?(?:不缩|缩不|卡|没缩)|死循环|左右端点|左右边界|二分(?:的)?边界|剩(?:下)?两个(?:数|点)|mid(?:取|写|算|错)|上下界弄反/i, advice:'单独推演只剩相邻两个值的情况，检查每一步区间是否严格缩小。', topic:'二分查找'},
  {name:'识别单调性', rule:/想不到.{0,8}二分|没想到.{0,8}二分|(?:不能|不会|没(?:有)?|难以|不容易)(?:发现|想到|看出|识别|转成|转化)(?:.{0,12})(?:判定|单调|可行性)|(?:想|看|找|发现)不(?:到|出).{0,12}(?:单调|可行性)|才发现.{0,8}二分/, advice:'练习把最优值改写为可行性判断，先验证相邻阈值之间是否单调。', topic:'二分查找'},
  {name:'状态设计', rule:/状态(?:没想|想不|定义|设错|该怎么|设计|开不|不会|漏|多了)|想不(?:到|出).{0,12}(?:状压|状态)|压成(?:位|整数)|不知道.{0,8}状态/, advice:'先写下两个前缀何时能共享后续决策，再去掉状态中无用的信息。', topic:'动态规划'},
  {name:'状态转移', rule:/转移(?:没想|出错|式|错|不会|漏|顺序|方程|写反)|递推(?:顺序|错)|依赖关系/, advice:'写一组小状态和依赖顺序，确认每种来源只计算一次。', topic:'动态规划'},
  {name:'贪心证明', rule:/贪心.{0,12}(?:证明|不敢|没证|想不清)|证明.{0,12}贪心|不会证(?:明)?|无法证明|交换论证/, advice:'先构造两种相邻决策，证明交换后结果不会更差。', topic:'贪心'},
  {name:'整数范围', rule:/溢出|爆\s*(?:int|long|ll)|忘(?:记|了)?(?:开|用)\s*(?:long long|ll|i64|int64)|整型范围|中间(?:值|结果)太大/i, advice:'估算乘加运算的中间值上界，确认在运算前已经完成类型提升。'},
  {name:'初始化', rule:/初始化|没有?清空|忘(?:记|了)?清|多测.{0,8}(?:清|重置)|残留|没重置/i, advice:'连续运行两组规模差很大的样例，检查状态是否残留。'},
  {name:'下标与数组', rule:/越界|数组(?:开|太)小|下标|索引错|位置偏一|偏移一位|off[- ]by[- ]one/i, advice:'用最短输入手推首尾下标，核对数组长度与闭开区间。'},
  {name:'边界与特判', rule:/边界|特判|空集|空串|漏(?:了|掉)?(?:情况|一个|一种|小|特殊)|没考虑|等号|极端情况/i, advice:'先列最小规模、重复值和恰好相等的输入，再补上边界测试。'},
  {name:'复杂度', rule:/超时|复杂度|时间不够优化|TLE\b|超内存|MLE\b/i, advice:'从最大数据范围反推允许的操作数，分别估算主要循环和额外空间。'},
  {name:'读题偏差', rule:/看错题|读错|题意|误解|审题|条件(?:看反|没读|漏)|看漏|输入格式/i, advice:'把约束改写成自己的话，逐条对照小样例确认。'},
  {name:'方法选择', rule:/方向错|方法错|一直(?:在想|想着|想用)|走偏|(?:开始|最初).{1,12}(?:其实|结果|后来)|没想到|看(?:了|过)?.{0,8}题解才|想不到|没(?:有)?(?:思路|头绪)|不知道怎么下手/i, advice:'先列数据范围、状态和目标，再选择一种能解释样例的办法。'},
] as const

export function inferPatterns(text: string) {
  const found = patterns.filter(p => positive(text, p.rule))
  return found.filter(p => !(p.name === '方法选择' && found.some(t => t.name !== '方法选择')) &&
    !(p.name === '边界与特判' && found.some(t => t.name === '二分边界')))
}

export function requestedPlatform(text: string): Platform | undefined {
  if (/洛谷|luogu/i.test(text)) return 'luogu'
  if (/atcoder|\b(?:abc|arc|agc)\s*\d*\b/i.test(text)) return 'atcoder'
  if (/codeforces|\bcf\b/i.test(text)) return 'codeforces'
}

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

export function recommendationRequest(text: string) {
  if (/写了|刷了|做了|刚刚(?:做|写)|刚(?:做|写)|上次|上周/.test(text) && !/推荐|再来|再(?:给|挑|找)|换一/.test(text)) return false
  return /(?:来|给|找|挑|推|选|出|换|刷|安排|练|组|抽|要|想做|想写|想来).{0,22}(?:题|训练|练习|盲练|一场|比赛|一套|一组|VP)|盲练(?:$|一|模式)|^换一(?:道|题|个|场)|不知道(?:今天)?(?:刷|练|写|做)(?:啥|什么)|今日(?:推荐|训练)|^推荐|^组卷/i.test(text) &&
    !/(?:不要|别|不用|先不|无需|不想)(?:再|现在)?(?:选|推荐|给|挑|练|来|出|换)/.test(text)
}

export function difficultyRange(text: string) {
  const clean = text.replace(/\d{1,4}[a-z]\d?\b/ig, '')
  const range = clean.match(/\b(\d{1,4})\s*(?:-|–|~|～|到|至)\s*(\d{1,4})\b/)
  if (range) return { min: Number(range[1]), max: Number(range[2]) }
  const one = clean.match(/(?:难度|rating|分数|分值|cf|atcoder)\s*[:：=]?\s*(\d{1,4})(?!\d|\s*(?:分钟|分内|小时|道|题))|\b(\d{3,4})\s*(?:分|左右|难度|的题|的)/i)
  if (!one) return {}
  const exact = Number(one[1] ?? one[2])
  const delta = /大概|约|附近|左右|上下/.test(text) ? (exact < 10 ? 1 : 100) : 0
  return { min: Math.max(0, exact-delta), max: exact+delta }
}

export function asksHelp(text: string) {
  return /(?:请|想要|求|需要|能|帮我|能否|给|要点|怎么|再来|再给).{0,12}(?:引导|提示|点拨|解题|分析|讲|解释|看看|代码|题解|解法|思路|查错|debug)|怎么(?:做|写|想|解|改|推|算)|为啥|为什么|(?:^|[，。？！\s])(?:给点|提示|讲讲|讲解|解释|题解|思路|帮帮我|看看代码|如何解)|错(?:在)?哪|哪(?:里|儿)(?:错|有问题)|hint\b/i.test(text) &&
    !/(?:不要|不用|别|无需|不需要|不想)(?:给|告诉|提示|讲|解|看|分析|剧透)/.test(text)
}

const CLAUSE_SPLIT = /[，。！？；：,.!?;:—…\n]+/
const END = '(?:(?:这[个条段次轮题道句事]|本[轮次题]|它们|它)?[了啦呀啊吧哈哦呢吗]{0,2})?$'
const VERB = `(?:记录|保存|存档|归档|提炼|沉淀|留档|留存|入库|落盘|记住|记下|记[入到进在成]|记(?:新|这次的?)?卡点|记一笔|存[入到进盘着]|存下(?:来)?|记${END}|存${END})`
const OBJ_VERB = `(?:写入|写[入进到]|更新|加入|放[入进]|添加)[^不别]{0,10}(?:记忆|笔记|档案|记录|错题|卡点|知识库)`
const ACTION = `(?:${VERB}|${OBJ_VERB})`
const STRONG_RE = new RegExp(`(?:请勿|切勿|勿|禁止|不许|不准|不要|别|不用|不必|不需要|无需|无须|不希望|不想|不愿|拒绝).{0,16}?${ACTION}`)
const BARE_RE = new RegExp(`不(?:被|再|予|做|作|进行)?${ACTION}`)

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
    return STRONG_RE.test(cleaned) || BARE_RE.test(cleaned)
  })
}

export function reportsPractice(text: string) {
  if (declinesRecording(text)) return false
  if (/想(?:做|刷|练|写|来)|帮我(?:选|挑|找|推)|给我(?:选|挑|来|找)|想要|常(?:见|犯).{0,4}错/.test(text) && !/卡了|没想到|写错|看了题解/.test(text)) return false
  if (/(?:不要|不必|不用|别|无需)(?:帮我)?(?:保|记)|(?:^|[ ,.，。!！])(?:如果|假如|假设|比如|举个例子)|\?|？|哪(?:些|里|题)|为什么|怎么(?:做|写|想|解|改|推)|有没|能否|帮我分析/.test(text)) return false
  return /(?:复盘[:：]|补记|记一下|帮我记|记一笔|记录一下|记下来|做个记录|留个记录|我(?:写|做|刷|解|看|尝试|碰|学|想到)|我.{0,6}(?:想|卡|会|解|写|过|wa|ac)|没(?:看|过|做|交|提交|想到|思路|头绪|写|清|考虑)|卡(?:了|在|住)|忘(?:记|了)|才(?:发现|做|过|知道|懂|想通)|想了|想不(?:到|出)|一直(?:想|在|没|WA)|(?:看|读|靠|参考|翻|问)了|(?:没|不)会|(?:一发|自己|独立|看题解|一次)(?:过|AC|做|解|写|想|才)|看题解|写错|做错|搞错|调了|过了|做对|(?:做|写|刷)出来(?:过|了)|AC了|才写出来|(?:每次|总是).{0,16}(?:漏掉|漏了|写错|忘记)|死循环|越界|开小|溢出)/i.test(text)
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

export type Resolution = {id?: string; options?: string[]; hasReference: boolean; dated?: string}
/** Match a specific attempt only when the reference identifies it. No silent use of the last recommendation. */
export function resolveProblem(text: string, history: DataSnapshot, anchor?: string, now = Date.now()/1000): Resolution {
  const ids = explicitProblems(text)
  const delta = /前天/.test(text) ? -2 : /昨天|昨日/.test(text) ? -1 : /今天|今日|刚刚|刚才/.test(text) ? 0 : null
  const dated = delta !== null ? reviewDate(now, delta) : undefined
  if (ids.length > 1) return { options: ids, hasReference: true, dated }
  if (ids.length === 1) return {id: ids[0], hasReference:true, dated}
  const index = text.match(/(?:[Aa][Bb][Cc]|[Aa][Rr][Cc]|[Aa][Gg][Cc]|[Cc][Ff]|的|第|那道|这个)\s*(?:的|里|那道|第)?\s*([a-z]\d?)(?![a-z0-9])|\b([a-z]\d?)\s*题/i)
  if (!dated && !index && anchor) return {id: anchor, hasReference:true}
  const platform = requestedPlatform(text)
  const task = (index?.[1] ?? index?.[2])?.toLowerCase()
  if (!task && !dated) return { hasReference:false }
  const candidates = history.submissions
    .filter(s => !platform || s.platform === platform)
    .filter(s => !task || s.key.toLowerCase().endsWith(task))
    .filter(s => !dated || reviewDate(s.submittedAt) === dated)
    .sort((a,b) => b.submittedAt - a.submittedAt)
    .map(s => s.problemId)
  const matches = [...new Set(candidates)]
  // An explicit “I never submitted” cannot be linked to a random submission from the same day.
  if (/没(?:有)?(?:提交|交)|没(?:有)?写/.test(text)) return {id: anchor, hasReference:true, dated}
  if (matches.length === 1) return {id:matches[0],hasReference:true, dated}
  return { options: matches.slice(0,10), hasReference:true, dated }
}
