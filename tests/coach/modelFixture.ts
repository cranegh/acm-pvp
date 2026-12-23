// SPDX-License-Identifier: GPL-3.0-only
import type {ModelRequest} from '../../src/shared/core'
import type {fixture} from '../fixture'

export function turnId(req: ModelRequest) {
  return Number(req.system.match(/本轮用户消息编号 (\d+)/)?.[1])
}

export async function invoke(req: ModelRequest, name: string, args: Record<string, unknown> = {}) {
  const tool = req.tools?.find(t => t.name === name)
  if (!tool) throw new Error('Missing tool ' + name)
  return await tool.invoke(args)
}

export function simulate(f: ReturnType<typeof fixture>, run: (req: ModelRequest) => Promise<string>) {
  const calls: ModelRequest[] = []
  f.ctx.model = {isConfigured: () => true, run: async req => { calls.push(req); return run(req) }}
  return calls
}
