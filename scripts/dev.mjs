import {createServer} from 'vite'
import {main} from './build.mjs'
import {start} from './start.mjs'
await main()
const server=await createServer({server:{host:'127.0.0.1',port:5181,strictPort:true}})
await server.listen()
try {await start({ACM_DEV_URL:'http://127.0.0.1:5181'})}
finally {await server.close()}
