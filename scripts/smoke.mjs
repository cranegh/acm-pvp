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
 await verifyTrainingEntry(page)
 assert.deepEqual(errors,[])
 console.log('OK')
}finally{
 await app?.close()
 await rm(dir,{recursive:true,force:true})
}

async function verifyTrainingEntry(page) {
 const nav = name => page.locator('.side-nav').getByRole('button',{name,exact:true}).click()
 await nav('智能训练')
 await page.getByRole('button',{name:'前往模型服务'}).click()
 await page.locator('#model').waitFor()
 assert.equal(await page.locator('.pref-sections button.active').innerText(),'模型服务')
 await nav('题库')
 await page.locator('.hj-item').first().waitFor()
 assert.equal(await page.getByText('加入自选训练').count(),0)
 assert.equal(await page.locator('.hj-item input[type=checkbox]').count(),0)
 await nav('AI 教练')
 await page.getByRole('button',{name:'新建对话'}).click()
 const input = page.locator('.dlg-input')
 await input.fill('重做 P1001')
 await input.press('Enter')
 const card = page.locator('.dlg-session')
 await card.filter({ hasText: '本地选题' }).waitFor()
 const sessions = await page.evaluate(() => window.acm.call('coach', 'sessions', {}))
 assert.ok(Array.isArray(sessions) && sessions.length > 0 && sessions[0].id)
 for (const [action, status] of [['finish', '已完成'], ['delete', '已删除']]) {
   await page.evaluate((p) => window.acm.call('coach', 'updateSession', p), { id: sessions[0].id, action })
   await card.filter({ hasText: status }).waitFor()
 }
 await card.locator('button').first().waitFor({ state: 'detached' })
 assert.equal(await card.locator('button').count(), 0)
}
