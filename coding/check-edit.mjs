// Integration check for installed, isolated clients. The replies are fixed
// protocol fixtures. This never loads a model or produces a study result.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { runEdit } from './runner.mjs'

const source = 'export const add = (a, b) => a - b\n'
const corrected = source.replace('a - b', 'a + b')
const instruction = 'Repair the sum in this function.'
const hex = () => randomBytes(16).toString('hex')

function call(index, name, args) {
  return {
    index:0, id:'call_' + index, type:'function',
    function:{ name, arguments:JSON.stringify(args) },
  }
}

function reply(res, alias, body, index) {
  const meta = {
    model: alias, id: 'fixture-' + index, created: Math.floor(Date.now()/1000),
    usage: {prompt_tokens:10, completion_tokens:5, total_tokens:15},
    timings: {cache_n:0, prompt_ms:1, predicted_ms:1},
  }
  if (!body.stream) {
    res.setHeader('Content-Type','application/json')
    const content = ['snippet.mjs','```js',corrected.trimEnd(),'```'].join('\n')
    res.end(JSON.stringify({...meta, object:'chat.completion',
      choices:[{index:0, finish_reason:'stop', message:{role:'assistant', content}}]}))
    return
  }
  res.setHeader('Content-Type','text/event-stream')
  const filePath = '/job/snippet.mjs'
  const tool = [
    call(0,'read',{filePath}),
    call(1,'edit',{filePath, oldString:'a - b', newString:'a + b'}),
  ][index]
  const delta = {role:'assistant', ...(tool ? {tool_calls:[tool]} : {content:'Done.'})}
  for (const choice of [
    {index:0, delta, finish_reason:null},
    {index:0, delta:{}, finish_reason:tool ? 'tool_calls' : 'stop'},
  ]) res.write('data: '+JSON.stringify({...meta, object:'chat.completion.chunk',choices:[choice]})+'\n\n')
  res.end('data: [DONE]\n\n')
}

async function check(client) {
  let index = 0
  const key = hex()
  const alias = 'gauge-'+hex()
  const listener = createServer(async (req,res)=>{
    if(req.headers.authorization!=='Bearer '+key) return res.writeHead(403).end()
    if(req.method==='GET' && req.url==='/v1/models'){
      res.setHeader('Content-Type','application/json')
      return res.end(JSON.stringify({data:[{id:alias}]}))
    }
    if(req.method!=='POST' || req.url!=='/v1/chat/completions') return res.writeHead(404).end()
    let json=''
    for await (const chunk of req) json+=chunk
    const body=JSON.parse(json)
    assert.equal(body.model,alias)
    assert.equal(body.stream,client==='opencode')
    assert(index<3,'The client kept requesting changes after completion.')
    reply(res,alias,body,index++)
  })
  listener.listen(0,'127.0.0.1')
  try {
    await once(listener,'listening')
    const connection={port:listener.address().port,key,alias}
    const change=await runEdit({
      action:'edit',model:'fixture',source,instruction,client,context:16384,connection,
    },AbortSignal.timeout(45_000))
    assert.equal(change.status,'complete')
    assert.equal(change.text.trimEnd(),corrected.trimEnd())
    assert.equal(index,client==='opencode' ? 3 : 1)
    console.log(client, 'applied the fixed fixture edit in isolation.')
  } finally {
    listener.closeAllConnections()
    listener.close()
  }
}

if (process.argv.length!==2) throw Error('This check accepts no files or custom tasks.')
for (const client of ['aider','opencode']) await check(client)
