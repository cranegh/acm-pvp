// SPDX-License-Identifier: GPL-3.0-only
import ReactMarkdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import katex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import {api,toast} from './ui'

export function Markdown({children}:{children:string}) {
  return <div className="markdown-body"><ReactMarkdown remarkPlugins={[gfm, math]} rehypePlugins={[[katex,{trust:false,strict:'ignore',maxSize:20,maxExpand:500}]]}
    skipHtml components={{
      img:({alt})=><span>{alt}</span>,
      a:({href,children})=>href?.startsWith('https://')?<a href={href} onClick={e=>{
        e.preventDefault()
        void api.app.openLink({url:href}).catch(e=>toast(e.message,'error'))
      }}>{children}</a>:<span>{children}</span>,
    }}>{children}</ReactMarkdown></div>
}
