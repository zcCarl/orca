import assert from 'node:assert/strict'
import { verifySharedEdge } from './verify-shared-edge.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { request } from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const binary = process.env.PRIVATE_TEST_CADDY
if (!binary || process.env.ORCA_BACKGROUND_LAUNCH !== '1') throw new Error('Set PRIVATE_TEST_CADDY and ORCA_BACKGROUND_LAUNCH=1')
const scratch = mkdtempSync(join(tmpdir(), 'orca-edge-drill-'))
const file = fileURLToPath(new URL('./Caddyfile', import.meta.url))
const assets = fileURLToPath(new URL('../../apps/private-console/dist', import.meta.url))
const env = {
  SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ORCA_BACKGROUND_LAUNCH: '1',
  APPDATA: scratch, LOCALAPPDATA: scratch, HOME: scratch, XDG_DATA_HOME: scratch, XDG_CONFIG_HOME: scratch,
  PRIVATE_DOMAIN:'edge.test', CONTENT_DOMAIN:'uploads.test'
}
const options = { cwd: scratch, env, windowsHide:true }
const local = '127.0.0.1'
const {WebSocket,WebSocketServer}=createRequire(new URL('../../apps/relay/package.json',import.meta.url))('ws')
const websocketServer=new WebSocketServer({noServer:true})
const certificate=join(scratch,'edge.pem')
const key=join(scratch,'edge.key')
const servers = []
let child, closed
async function listen(handler) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0,local)
  await once(server,'listening')
  return server
}

function probe(port,host,path,method='GET') {
  return new Promise((done,fail)=>{
    const req=request({host:local,port,path,method,agent:false,servername:host,ca:readFileSync(certificate),headers:{host,authorization:'Bearer synthetic',cookie:'demo=1','x-private-source':'synthetic','x-real-ip':'192.0.2.12','x-forwarded-for':'192.0.2.34',forwarded:'for=192.0.2.56'}}, res=>{
      res.setEncoding('utf8')
      let body=''
      res.on('data',chunk=>{body+=chunk})
      res.on('error',fail)
      res.on('end',()=>done({status:res.statusCode,headers:res.headers,body}))
    })
    req.setTimeout(3000,()=>req.destroy(new Error('edge timeout')))
    req.on('error',fail)
    req.end()
  })
}

async function verifySocket(port, path) {
  const host='relay.edge.test'
  const socket = new WebSocket(`wss://${host}:${port}${path}`, {
    ca:readFileSync(certificate), family:4, lookup:(_name,_options,done)=>done(null,local,4),
    handshakeTimeout:4000, followRedirects:false
  })
  const signal = AbortSignal.timeout(6000)
  try {
    await once(socket,'open',{signal})
    const message=once(socket,'message',{signal})
    const payload=Buffer.from([0,255,3,5,1,0])
    socket.send(payload)
    const [data,binary]=await message
    assert(binary)
    assert.deepEqual(data,payload)
    const closed=once(socket,'close',{signal})
    socket.close(1000)
    assert.equal((await closed)[0],1000)
  } finally {socket.terminate()}
}

try {
  const cli = name=>execFileSync(binary,[name,'--config',file,'--adapter','caddyfile'],{...options,encoding:'utf8',timeout:15000})
  cli('validate')
  const config=JSON.parse(cli('adapt'))
  execFileSync(process.env.OPENSSL_BIN || 'openssl',[
    'req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=*.edge.test',
    '-addext','subjectAltName=DNS:*.edge.test,DNS:uploads.test','-keyout',key,'-out',certificate
  ],{cwd:scratch,windowsHide:true,timeout:15000,stdio:'pipe'})
  const endpoints=new Map()
  for(const name of ['api','relay','push','catalog']) {
    const server=await listen((req,res)=>{
      res.setHeader('set-cookie','demo=synthetic')
      res.end(JSON.stringify({name,path:req.url,host:req.headers.host,source:req.headers['x-private-source'],forwardedFor:req.headers['x-forwarded-for'],real:req.headers['x-real-ip'],forwarded:req.headers.forwarded,auth:!!req.headers.authorization,cookie:!!req.headers.cookie}))
    })
    if(name==='relay') server.on('upgrade',(req,socket,head)=>{
      if(!['/v1/host/control','/v1/host/data/sample','/v1/connect/sample'].includes(req.url) || req.headers['x-private-source']!==local) return socket.destroy()
      websocketServer.handleUpgrade(req,socket,head,ws=>{
        ws.on('message',(data,binary)=>ws.send(data,{binary}))
      })
    })
    endpoints.set(name+':8080',`${local}:${server.address().port}`)
  }
  function mapRoutes(value) {
    if(!value || typeof value!=='object') return
    if(value.handler==='reverse_proxy') for(const upstream of value.upstreams){
      assert(endpoints.has(upstream.dial),'unexpected upstream')
      upstream.dial=endpoints.get(upstream.dial)
    }
    if(value.root==='/srv/console') value.root=assets
    for(const child of Object.values(value)) mapRoutes(child)
  }
  await verifySharedEdge({binary, file, options, scratch, mapRoutes, listen})
  const listeners=Object.values(config.apps.http.servers)
  assert.equal(listeners.length,1)
  const [edge]=listeners
  mapRoutes(edge.routes)
  const reservation=await listen()
  const port=reservation.address().port
  await new Promise(done=>reservation.close(done))
  edge.listen=[`${local}:${port}`]
  edge.automatic_https={disable:true}
  edge.protocols=['h1','h2']
  edge.tls_connection_policies=[{}]
  config.apps.tls={certificates:{load_files:[{certificate,key}]}}
  config.admin={disabled:true}
  const path=join(scratch,'edge.json')
  writeFileSync(path, JSON.stringify(config),{flag:'wx'})
  child=spawn(binary,['run','--config',path],{...options,stdio:['ignore','ignore','inherit']})
  closed=once(child,'close')
  const cloud='cloud.edge.test'
  for(let attempt=0;attempt<100;attempt++) {
    try {
      const page=await probe(port,cloud,'/console')
      assert.equal(page.status,200)
      assert.equal(page.body,readFileSync(join(assets,'index.html'),'utf8'))
      assert.equal(page.headers['cache-control'],'no-store')
      break
    }catch(error){
      if(error.code!=='ECONNREFUSED'||child.exitCode!==null||attempt===99) throw error
      await delay(50)
    }
  }
  const routes=[
    ['cloud','/v1/web/me','api'],['cloud','/v1/desktop/project/identity','api','POST'],
    ['relay','/v1/assign','relay','POST'],['relay','/v1/host/control','relay'],['relay','/v1/connect/demo','relay'],
    ['push','/v1/devices','push','POST'],['share','/v1/artifacts','api'],['connect','/hooks/demo','api','POST'],
    ['dist','/catalog/official.git/info/refs?service=git-upload-pack','catalog'],
    ['dist','/sample/tool.git/git-upload-pack','catalog','POST'],['dist','/releases/stable','api'],
    ['oidc','/v1/project/verify','api','POST'],['oidc','/.well-known/openid-configuration','api'],
    ['content','/content/fixture','api']
  ]
  for(const [domain,url,name,method] of routes){
    const host=domain==='content'?env.CONTENT_DOMAIN:domain+'.edge.test'
    const response=await probe(port,host,url,method)
    assert.equal(response.status,200,`${host}${url}: ${response.status}`)
    const body=JSON.parse(response.body)
    assert.equal(body.name,name)
    assert.equal(body.path,url)
    assert.equal(body.host,host)
    assert.equal(body.source,local)
    assert.equal(body.forwardedFor,local)
    assert.equal(body.real,undefined)
    assert.equal(body.forwarded,undefined)
    const stripped=domain==='content'||name==='catalog'
    assert.equal(body.auth,!stripped)
    assert.equal(body.cookie,!stripped)
    if(domain==='content') assert.equal(response.headers['set-cookie'],undefined)
    assert.equal(response.headers['x-content-type-options'],'nosniff')
  }
  for(const [host,url] of [[cloud,'/v1/project/verify'],['oidc.edge.test','/v1/desktop/project/identity'],['relay.edge.test','/v1/web/me'],['uploads.test','/console'],['dist.edge.test','/catalog/official.git/git-receive-pack']]) {
    assert.equal((await probe(port,host,url)).status,404,host+url)
  }
  for (const path of ['/v1/host/control','/v1/host/data/sample','/v1/connect/sample']) await verifySocket(port,path)
  console.log(`OK: Caddy validation, HTTPS console, ${routes.length} loopback TLS routes, 5 host/path exclusions, content and catalog header isolation, 3 WSS round trips`)
} finally {
  for(const socket of websocketServer.clients) socket.terminate()
  websocketServer.close()
  if(child && child.exitCode===null && child.signalCode===null) child.kill()
  if(closed) await closed
  for(const server of servers) if(server.listening){server.closeAllConnections();server.close()}
  if(dirname(scratch)===resolve(tmpdir()) && basename(scratch).startsWith('orca-edge-drill-')) rmSync(scratch,{recursive:true,force:true,maxRetries:4})
}
