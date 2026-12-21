// SPDX-License-Identifier: GPL-3.0-only
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {createServer,type Server as HttpServer} from 'node:http'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {CallToolRequestSchema,ListToolsRequestSchema,type Tool as McpTool} from '@modelcontextprotocol/sdk/types.js'
import type {Tool} from '../shared/core'

export class LocalMCP {
  private server?:HttpServer
  private url=''
  private token=''
  constructor(private tools:()=>Tool[],private version:string) {}
  state(){return this.url?{running:true,url:this.url}:{running:false}}
  connection() {
    if(!this.url)throw new Error('请先启用本地 MCP。')
    return JSON.stringify({mcpServers:{'acm-pvp':{
      type:'http',url:this.url, headers:{Authorization:'Bearer '+this.token}
    }}},null,2)
  }
  async start(){
    if(this.server)return
    this.token=randomBytes(32).toString('base64url')
    const server=createServer({maxHeaderSize:8192,requestTimeout:12_000},async(req,res)=>{
      try {
        if(!this.url||req.headers.host!==new URL(this.url).host||req.headers.origin||req.url!=='/mcp'){
          res.writeHead(403).end()
          return
        }
        const expected=Buffer.from('Bearer '+this.token)
        const actual=Buffer.from(req.headers.authorization??'')
        if(actual.length!==expected.length||!timingSafeEqual(actual,expected)){
          res.writeHead(401).end()
          return
        }
        if(req.method!=='POST'){res.writeHead(405,{Allow:'POST'}).end();return}
        if(!req.headers['content-type']?.startsWith('application/json')){res.writeHead(415).end();return}
        const parts:Buffer[]=[]
        let bytes=0
        for await(const chunk of req){
          bytes+=chunk.length
          if(bytes>64*1024){res.writeHead(413).end();return}
          parts.push(chunk)
        }
        const body=JSON.parse(Buffer.concat(parts).toString('utf8'))
        if(Array.isArray(body)||this.server!==server){res.writeHead(400).end();return}
        const instance=new Server({name:'acm-pvp',version:this.version},{capabilities:{tools:{}}})
        const tools=this.tools()
        instance.setRequestHandler(ListToolsRequestSchema,async()=>({tools:tools.map(t=>({
          name:t.name,description:t.description,inputSchema:t.parameters as McpTool['inputSchema'],
          annotations:{readOnlyHint:true,openWorldHint:false}
        }))}))
        instance.setRequestHandler(CallToolRequestSchema,async request=>{
          const name=request.params.name
          const tool=tools.find(t=>t.name===name)
          try {
            if(!tool || this.server!==server)throw new Error()
            const result=await tool.invoke(request.params.arguments??{})
            return {content:[{type:'text',text:JSON.stringify(result)}]}
          } catch {
            return {content:[{type:'text',text:'无法执行查询，请检查工具名称和输入。'}],isError:true}
          }
        })
        const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true})
        res.once('close',()=>void instance.close().catch(()=>{}))
        await instance.connect(transport)
        await transport.handleRequest(req,res,body)
      } catch {
        if(!res.headersSent)res.writeHead(400)
        res.end()
      }
    })
    this.server=server
    server.maxConnections=8
    try {
      await new Promise<void>((resolve,reject)=>{
        server.once('error',reject)
        server.listen(0,'127.0.0.1',resolve)
      })
      const address=server.address()
      if(!address||typeof address==='string'||server!==this.server)throw new Error()
      this.url='http://127.0.0.1:'+address.port+'/mcp'
    }catch{
      this.stop()
      throw new Error('无法启动 MCP 服务，请检查本机回环网络。')
    }
  }
  stop(){
    this.server?.close()
    this.server?.closeAllConnections()
    this.server=undefined
    this.url=''
    this.token=''
  }
}
