// SPDX-License-Identifier: GPL-3.0-only
import type { CoachAction } from './api'
import { asksHelp, declinesRecording, recommendationRequest, reportsPractice } from './language'

type Intent = 'hint' | 'explain' | 'link' | 'duration' | 'notes' | 'summary' | 'vp' |
  'recommend' | 'similar' | 'retest' | 'note' | 'chat' | 'decline' | 'exit'

const vpMention = /(?<![a-z])vp(?![a-z])|virtual\s*particip|虚拟(?:参赛|赛|比赛)|虚参|模拟赛/i
function leavesVP(clause: string): boolean {
  if (!vpMention.test(clause) || /(?:别|不要|不想)(?:退出|取消|结束|关)/.test(clause)) return false
  // Only negate a VP action. “能不能找一场不超过两小时的 VP” requests a contest.
  return /退出|退了|结束|取消|离开|关闭|跳过|切出|停止|算了|别继续|(?:先不|不想|别|不要|不再|不)(?:再)?(?:打|做|练|看|聊|参加|继续)/.test(clause)
    || /(?:不想|不再|不要|不用|先不|别)(?:再)?(?:vp|虚拟参赛|模拟赛|虚参)|(?:vp|虚拟参赛|模拟赛|虚参)(?:先不|不用|不要)/i.test(clause)
}
const clauses = /[，,。！？!?；;\n]|但是|不过|而是|可是|然而/
// Limit a refusal to its own clause so a following positive request still works.
function declinesSelection(clause: string): boolean {
  if (/(?:不要|别|不用|不想)(?:再)?(?:取消|跳过|放弃)/.test(clause)) return false
  if (/(?:不要|别|不用|无需|不想|不必|不打算|不再|先不).{0,8}(?:重做|重练|重刷|再考|再测|再做|再刷|建(?:立)?训练单|生成训练单|安排练习)/.test(clause)) return true
  return /(?:取消|跳过|放弃)(?:重做|选题|练习|换题|这道题)?[了吧啊]*$/.test(clause) ||
    /(?:不要|别|不用|先不|无需|不需要|不想|不必|不打算|不再|不)(?:你|让我|替我|帮我|给我|再|先|直接|继续|去){0,4}(?:重(?:新)?[做练刷考写测]|[做练刷选挑碰换推]|考我|测我|原题|新题|出题|组卷|安排|给我.{0,4}题)/.test(clause)
}

function asksForAdvice(text: string): boolean {
  if (/要不要|需不需要|应不应该|该不该|合不合适|适不适合|值不值得|有必要|是否|要不然|比较好[？?]/.test(text)) return true
  if (/(?:帮我|给我|能否|能不能|可不可以|我想要).{0,8}(?:找|挑|选|推荐|出)[一几两]?([道场套个]|些)/.test(text)) return false
  return /(?:你觉得|你认为|需要|应该|应当|适合|合适|值得|建议|推荐我|重做|重刷).{0,18}[吗么呢嘛？?]/.test(text)
}

const similar = /同(?:类|类型|题型|一类型|样类型|一类)|类似|相似|举一反三|变式|(?:思路|题型|考点|难度)(?:差不多|相近|接近|一样)|换.{0,4}类似|同样的(?:题|知识点)|(?:跟|和).{1,16}差不多的题/
const retest = /重(?:新)?(?:做|练|刷|考|测|写)|复测|再测(?:验)?(?:我)?一[遍次回]|再(?:做|刷|练|写)(?:下|一[下遍次回]|[这那它]|原题)|再考(?:考)?(?:我)?(?:一[遍次回]|1次|[这那]|原题)|(?:做|练|刷|考)(?:一次|一遍|下|一下)?原题/
const brief = /简报|近况|进度|总结|复盘|回顾|分析一下|近期表现|弱项|薄弱|画像|不足|常犯|常见|错题统计/

function help(text: string): 'hint' | 'explain' | undefined {
  // Negation only applies to its own request, e.g. “别给题解，给点提示”.
  const requested = text.replace(/(?:不要|不必|不用|不需要|无需|不想|别|先不)(?:再|只|直接|给我|给|告诉我|讲|看|听|要|用|任何|一点|完整|详细|小|点|个|的|剧透)*(?:提示|引导|讲解|题解|答案|解法|思路|剧透|解释)/gi,' ')
  if (/展开说说|展开讲|详细(?:讲|拆解)|讲解|讲讲|讲(?:一下|透|清楚|明白|下|这|一讲)|解释|详解|完整(?:的)?(?:思路|做法|解法)|(?:请|求|给|想看|要|来|直接|^).{0,9}(?:题解|解答|答案)|^(?:题解|解法)/.test(requested)
    && !/(?:看|听|读|参考|翻|靠)(?:了|过|完|过了)?(?:官方)?(?:讲解|题解|答案)/.test(requested)) return 'explain'
  if (/(?:给|求|来|要|一点|点|只|有|先|^).{0,8}(?:提示|点拨|引导|思路|方向|提点)|提醒我|指(?:点|个|一下).{0,5}方向|(?:提示|点拨)(?:一下|下|我|呢|$)|如何(?:下手|做|解)|怎么入手/i.test(requested)
    && !/(?:看|问|用|靠|听)(?:了|过|完|过了)?(?:一点|点)?提示/.test(requested)) return 'hint'
  if (asksHelp(requested)) return 'hint'
}

export function wantsNotes(text: string): boolean {
  return /笔记|卡点|(?:练习|复盘|避坑|做题|易错)记录|自述|原话|记过|记下|之前的记录|上次的记录|卡在哪/.test(text)
    && /查|搜|检索|翻|找|看|列出|回顾|回忆|哪些|最近|上次|以前|之前|历史|调出|读取|展示|有没有|还记得/.test(text)
}

// Classify once. A read-only question must not also create a training set or a note.
export function routeTurn(text: string, action?: CoachAction): {intent: Intent; exitVP: boolean} {
  const compact = text.replace(/\s+/g,'')
  const parts = compact.split(clauses)
  const exitVP = parts.some(leavesVP)
  const route = (intent: Intent) => ({intent, exitVP})
  if (action === 'note') return route(declinesRecording(text) ? 'decline' : 'note')
  if (action === 'hint' || action === 'explain') return route(action)
  if (/链接|网址|原题地址|题目地址|原题在哪|打开(?:这道)?(?:原题|题面)|\burl\b/i.test(text)) return route('link')
  if (/(?:查|看|上次|原题|之前).{0,12}(?:耗时|用时|时长)|(?:耗时|用时|花了?|用了?|做了?|写了?|刷了?|卡了?|耗了?).{0,8}(?:多久|多长时间|多少(?:时间|分钟|小时)|几(?:分钟|小时))|(?:耗时|用时)[？?]?$/.test(compact)) return route('duration')
  if (/(?:推荐|选|挑|安排|推送).{0,14}(?:理由|原因|依据|标准|为什么)|(?:为什么|为啥|为何).{0,14}(?:选|推荐|挑|安排)/.test(compact)) return route('summary')
  if (wantsNotes(text)) return route('notes')
  if (action === 'review' || action === 'analyse') return route('summary')
  const declined = parts.some(declinesSelection)
  const positive = parts.filter(clause => !declinesSelection(clause) && !leavesVP(clause)).join(' ')
  const request = help(text)
  if (!request && asksForAdvice(compact)) return route('summary')
  if (similar.test(positive) && /出|来|换|练|挑|给|找|刷|推|举一反三/.test(positive) && !/讲解|提示|复盘|总结/.test(positive)) return route('similar')
  if (request && !/训练简报|总结|训练情况|训练进度|分析近况|复盘最近/.test(text)) return route(request)
  const vp = !exitVP && (vpMention.test(text) || /(?:一场|场).{0,16}(?:比赛|ABC|CF)|(?:比赛|ABC|CF).{0,10}一场/i.test(text))
  if (vp && /推荐|挑|选|安排|找|来|换|给我|想打|打一?场|练一?场|拉一?场|参加/.test(text) && !/复盘|总结|分析|上次/.test(text)) return route('vp')
  if (action === 'vp' && !exitVP) return route('summary')
  if (/总结|回顾|汇总|赛后复盘|(?:帮我|请|给我|想要?)复盘|复盘一下|为什么/.test(text)) return route('summary')
  if (similar.test(positive) && /题|练|出|换|再来|举一反三/.test(positive)) return route('similar')
  if (retest.test(positive) && !/(?:刚才|刚刚|已经|我之前|重(?:做|练|写|刷)了|又做了|做完了|刷完了|通过了|AC了)/i.test(positive)) return route('retest')
  if (declined && reportsPractice(text) && /(?:做|刷|写)(?:完|出来)|AC过|通过了/i.test(positive)) return route('note')
  if (recommendationRequest(positive) && (!declined || /推荐|再来|换一|给我|帮我|挑一|出一/.test(positive))) return route('recommend')
  if (declined) return route('decline')
  if (exitVP) return route('exit')
  if (reportsPractice(text)) return route('note')
  return route(brief.test(text) || vp ? 'summary' : 'chat')
}
