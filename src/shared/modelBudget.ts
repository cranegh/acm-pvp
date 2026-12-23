// SPDX-License-Identifier: GPL-3.0-only
/** A conservative estimate for mixed Chinese, English and JSON when the
 * provider does not expose a tokenizer. Count line breaks and punctuation. */
export function tokenCost(text: string) {
  let cost = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    cost += code > 0xffff ? 3 : code > 127 ? 1.6 : /[a-zA-Z0-9 ]/.test(character) ? .36 : .75
  }
  return Math.ceil(cost)
}

export const defaultWindow = 32_768
export const replyReserve = (tokens: number) => Math.min(4096, Math.floor(tokens * .16))
export const toolReserve = (tokens: number) => Math.min(12_000, Math.floor(tokens * .24))

export function fitExcerpt(text: string, budget: number) {
  if (budget < 4) return ''
  if (tokenCost(text) <= budget) return text
  let from = 0, to = Math.min(text.length, budget * 3)
  while (from + 1 < to) {
    const mid = Math.floor((from + to) / 2)
    if (tokenCost(text.slice(0, mid)) + 2 <= budget) from = mid
    else to = mid
  }
  return text.slice(0, from).replace(/[\uD800-\uDBFF]$/, '') + '…'
}
