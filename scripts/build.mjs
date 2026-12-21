import {build as bundle} from 'esbuild'
import {build as renderer} from 'vite'
import sharp from 'sharp'
import {mkdir,writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'

export async function main(){
  const icon=await sharp('resources/icon.svg').resize(512).png().toBuffer()
  await mkdir('dist',{recursive:true})
  await writeFile('resources/icon.png',icon)
  const winIcon=await sharp(icon).resize(256).png().toBuffer()
  const header=Buffer.alloc(22)
  header.writeUInt16LE(1,2)
  header.writeUInt16LE(1,4)
  header.writeUInt16LE(1,10)
  header.writeUInt16LE(32,12)
  header.writeUInt32LE(winIcon.length,14)
  header.writeUInt32LE(22,18)
  await writeFile('resources/icon.ico',Buffer.concat([header,winIcon]))
  await bundle({
    entryPoints:{main:'src/main/index.ts',preload:'src/preload/index.ts'},
    bundle:true,outdir:'dist',outExtension:{'.js':'.cjs'},format:'cjs',
    platform:'node',target:'node24',external:['electron'],legalComments:'eof',
    define:{'process.env.NODE_ENV':'"production"'},
    logLevel:'info'
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  await main()
  await import("./notices.mjs")
  await renderer({base:'./',build:{outDir:'dist/renderer',emptyOutDir:true,chunkSizeWarningLimit:1600}})
}
