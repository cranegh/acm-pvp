import {readFileSync,readdirSync,writeFileSync,existsSync} from 'node:fs'
const notices=['ACM PvP • GPL-3.0-only','ICPC Workbench (ZF3373/icpc-workbench, 5e126d1) • GPL-3.0','CF Compass and Carrot • see licenses/','Third-party notices for application and build dependencies']
for(const name of Object.keys(JSON.parse(readFileSync('package-lock.json')).packages).sort()){
 if(!name||!existsSync(name+'/package.json'))continue
 const pkg=JSON.parse(readFileSync(name+'/package.json'))
 const files=readdirSync(name,{withFileTypes:true}).filter(f=>f.isFile()&&/^(licen[sc]e|notice|copying)([.-]|$)/i.test(f.name))
 notices.push(pkg.name+' '+pkg.version+' '+(pkg.license||''),...files.map(f=>readFileSync(name+'/'+f.name,'utf8')))
}
writeFileSync('dist/THIRD-PARTY.txt',notices.join('\n\n'))
