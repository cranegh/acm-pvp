import {_electron} from 'playwright-core'
import electron from 'electron'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
const dir=await mkdtemp(join(tmpdir(),'acm-ui-'))
const binary=process.argv[2]
const errors=[]
let app
try{
 app=await _electron.launch({executablePath:binary?resolve(binary):electron,args:['--user-data-dir='+dir,'--disable-gpu',...(process.platform==='linux'?['--no-sandbox','--ozone-platform=x11']:[]),...(binary?[]:['.'])],timeout:20000})
 const page=await app.firstWindow({timeout:15000})
 page.setDefaultTimeout(7500)
 page.on('pageerror',e=>errors.push(e.message))
 assert.equal(await app.evaluate(({app})=>app.getPath('userData')),dir)
 for(const name of ['训练概览','智能训练','虚拟参赛','刷题记录','题库','个人画像','设置','AI 教练']){
  await page.locator('.side-nav,.profile-link').getByText(name,{exact:true}).first().click({timeout:1500}).catch(()=>page.getByRole('button',{name,exact:true}).first().click())
  await page.waitForTimeout(250)
  assert.ok(!await page.getByText('页面暂时无法显示').count(),name)
  console.log(name,await page.locator('h1').allTextContents())
 }
 await page.locator('.dlg-input').fill('CF4A 我看了题解才 AC，卡了半小时')
 await page.locator('.dlg-input').press('Enter')
 await page.locator('.dlg-assistant').first().waitFor()
 const result=await page.evaluate(()=>window.acm.call('data','summary'))
 assert.equal(result.seen,1)
 assert.deepEqual(errors,[])
 console.log('OK')
}finally{
 await app?.close()
 await rm(dir,{recursive:true,force:true})
}
