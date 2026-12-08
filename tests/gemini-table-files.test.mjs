import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { geminiTableContext, lookupTableFiles } from '../src/gemini-table-files.js'

const user = (text, kind = 'user') => ({ role: 'user', source: { kind }, content: [{ type: 'text', text }] })
const signal = new AbortController().signal
const file = path => ({ kind: 'file', path })
const pathsOf = block => JSON.parse(block.text.split('\n')[1])

test('a natural Mission and localization request discovers relevant paths without mentions or unrelated table names', async () => {
  const question = user('请先过一下本项目已有的任务，配置在Mission表里，文案请对照本地化表。')
  const result = await geminiTableContext([question, user('quoted history', 'session-reference')], async (queries, deadline) => {
    assert.ok(queries.includes('mission') && queries.includes('localization'))
    assert.equal(deadline.aborted, false)
    return queries.map(q => ({
      mission: [file('Design/Mission.csv'), file('Design/MissionRewards.xlsx'), file('Design/Mission.ts')],
      localization: [file('Data\\Localization\\zh-CN.json'), file('Design/Mission.csv')],
      '.csv': [file('Unrelated/Payments.csv')],
    })[q] ?? [])
  }, signal, 'test-credential')
  assert.deepEqual(new Set(pathsOf(result)), new Set(['Design/Mission.csv', 'Data/Localization/zh-CN.json', 'Design/MissionRewards.xlsx']))
  const generic = await geminiTableContext([user('自己找表')], async () => [[file('配置/掉落.ods'), file('src/plugin.js')]], signal)
  assert.deepEqual(pathsOf(generic), ['配置/掉落.ods'])
})

test('only the current direct request can ask for a project lookup', async () => {
  const never = () => assert.fail('no lookup for unrelated or quoted content')
  for (const messages of [
    [user('找任务表'), { role: 'assistant', content: [] }, user('你好')],
    [user('你好'),user('找任务表','session-reference')],
    [user('找任务表','schedule')], [user('找任务表','agent-message')],
    [user('不要查找项目表格，只解释这个词')],
    [user('请用 Markdown 列出一个比较表格')],
    [user('帮我查找数据库里的表格')],
    [user('请用 read_file 读取项目里的 @Tables/Mission.csv')],
    [user('在 @Tables/Mission.csv 这份任务表中找出第一个任务')],
  ]) assert.equal(await geminiTableContext(messages,never,signal),undefined)
  let words
  const result = await geminiTableContext([user('不用 PowerShell，直接找装备表')], async q => {words=q;return [[]]},signal)
  assert.ok(words.includes('装备')); assert.deepEqual(pathsOf(result),[])
})

test('table metadata stays bounded, workspace-relative and free of credentials or hidden paths', async () => {
  const credential = 'test-credential'
  const rejected = ['../Mission.csv','C:\\outside\\Mission.csv','//share/Mission.csv','C:Mission.csv','/Mission.csv','.private/Mission.csv','a/../Mission.csv','a\n.csv','secrets/data.csv','node_modules/table.csv', credential+'.csv']
  const result = await geminiTableContext([user('帮我找表')], async () => [[...rejected.map(file),{kind:'directory',path:'dir.csv'},file('Design/正常.csv')]], signal, credential)
  assert.deepEqual(pathsOf(result), ['Design/正常.csv'])
  const many = q => q.map((_,i)=>Array.from({length:20},(_,j)=>file('a'.repeat(100)+'/'+i+'-'+j+'.csv')))
  const paths = pathsOf(await geminiTableContext([user('找表')],many,signal))
  assert.ok(paths.length === 32 && Buffer.byteLength(JSON.stringify(paths)) <= 6000)
  assert.equal(await geminiTableContext([user('找表')],()=>Promise.reject(Error('provider absent')),signal),undefined)
  const abort = new AbortController()
  const pending = geminiTableContext([user('找表')],()=>new Promise(()=>{}),abort.signal)
  abort.abort(); await assert.rejects(pending,{name:'AbortError'})
})

test('path discovery uses only the initiating session, its resolved workspace and its file-reference service', async () => {
  const cwd=process.cwd(), other=join(cwd,'other')
  const session={id:'active',header:{cwd}},agent={session}
  let effective=cwd, calls=0
  const serviceFor=(owner,key)=>{
    assert.equal(owner,agent)
    return key==='workingDirectory'?{ensure:async()=>effective}:{list:async (a,query,s)=>{ assert.equal(a,agent);assert.equal(s,signal);calls++;return [file(query+'.csv')] }}
  }
  const request={sessionId:'active',cwd}
  assert.deepEqual(await lookupTableFiles(agent,request,serviceFor,['mission'],signal),[[file('mission.csv')]])
  assert.equal(await lookupTableFiles(agent,{...request,sessionId:'foreign'},serviceFor,['mission'],signal),undefined)
  effective=other
  assert.equal(await lookupTableFiles(agent,request,serviceFor,['mission'],signal),undefined)
  effective=cwd
  const changing=(a,key)=>key==='fileReferences'?{list:async()=>{session.header.cwd=other;return [file('wrong.csv')]}}:serviceFor(a,key)
  assert.equal(await lookupTableFiles(agent,request,changing,['mission'],signal),undefined)
  assert.equal(calls,1)
})
