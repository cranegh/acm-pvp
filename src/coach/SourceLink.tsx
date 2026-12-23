// SPDX-License-Identifier: GPL-3.0-only
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquareText, X } from 'lucide-react'
import { api, toast } from '../shared/ui'
import { formatLocalDateTime } from '../shared/time'
import type { MessageSource } from './api'

/** Read the current local copy on demand, never store a second quoted copy. */
export function SourceLink({source}: {source: MessageSource}) {
  const [text, setText] = useState<string>()
  const [loading, setLoading] = useState(false)
  const date = formatLocalDateTime(source.createdAt)
  async function show() {
    setLoading(true)
    try {
      const log = await api.coach.messages({id: source.threadId})
      const message = log.messages.find(m => m.id === source.messageId && m.role === 'user')
      if (!message || message.reuse !== 'allowed' || message.createdAt !== source.createdAt) throw new Error()
      setText(message.content)
    } catch { toast('原话已删除或停止引用。', 'info') }
    finally { setLoading(false) }
  }
  return <>
    <button type="button" className="btn small ghost" disabled={loading} onClick={() => void show()}
      title="查看本机保存的原话">
      <MessageSquareText size={13}/>{date.slice(0, 10)} · 消息 #{source.messageId}
    </button>
    {text !== undefined && createPortal(<div className="overlay" onMouseDown={e => {
      if (e.target === e.currentTarget) setText(undefined)
    }}>
      <section className="modal stack" role="dialog" aria-modal="true" aria-label="查看原话">
        <div className="between"><h2>查看原话</h2>
          <button autoFocus className="icon-btn" aria-label="关闭" onClick={() => setText(undefined)}><X size={16}/></button>
        </div>
        <small className="muted">{date} · 对话 #{source.threadId} · 消息 #{source.messageId}</small>
        <p style={{whiteSpace:'pre-wrap', overflowWrap:'anywhere', maxHeight:'55vh', overflowY:'auto'}}>{text}</p>
      </section>
    </div>, document.body)}
  </>
}
