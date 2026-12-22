const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const sharp = require('sharp');
const { createVideoRouter, extractVideoUrls } = require('../video-api');
const realFetch = global.fetch;
const servers = [], folders = [], routers = [];
const MP4 = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
const videoResponse = () => new Response(MP4, {headers:{'content-type':'video/mp4','content-length':String(MP4.length)}});
after(async () => {
  await Promise.all(routers.map(router=>router.close?.()));
  await Promise.all(servers.map(s => new Promise(r => s.close(r))));
  await Promise.all(folders.map(p => fs.rm(p, { recursive: true, force: true })));
});
const catalog = () => Response.json({data:['MiniMax-H3','MiniMax-H3-Highspeed','MiniMax-H3-Lite','MiniMax-H3-Max','MiniMax-H3-Image','gpt-image-2.6-flare','happywan','wan3.0-video'].map(id=>({id}))});
const created = url => Response.json(url.endsWith('/v2/video_generation')
  ? { task_id: 'native-task-123' } : { id:'native-task-123',status:'queued' });
const completed = () => Response.json({id:'native-task-123',status:'completed'});
const legacyCompleted = url => Response.json({task:{id:'native-task-123',status:'succeeded',content:{url}}});
function videoMock({ submit = created, poll = completed, models = async()=>catalog(), media = async()=>videoResponse() } = {}) {
  const calls=[];
  const upstream=async(url,options={})=>{
    calls.push({url:String(url),...options});
    if(String(url).endsWith('/v1/models'))return models(url,options);
    if(String(url).endsWith('/v1/videos') && options.method==='POST')return submit(url,options);
    if(String(url).includes('/v1/videos/') && options.method==='GET'){
      return String(url).endsWith('/content') ? media(url,options) : poll(url,options);
    }
    if(String(url).includes('/api/v1/tasks/') && options.method==='GET')return poll(url,options);
    if(String(url).endsWith('/v2/video_generation') && options.method==='POST')return submit(url,options);
    if(String(url).includes('/v2/query/video_generation/') && (!options.method||options.method==='GET'))return poll(url,options);
    if(new URL(url).hostname==='media.example.com')return media(url,options);
    throw Error('Unexpected upstream endpoint: '+url);
  };
  upstream.calls=calls;
  upstream.generations=()=>calls.filter(c=>c.method==='POST');
  return upstream;
}
async function setup(upstream, folder, provider={baseUrl:'https://gateway.example/v1',apiKey:'test-key'},workerIntervalMs=0) {
  const storageDir=folder||await fs.mkdtemp(path.join(os.tmpdir(),'minimax-video-test-'));
  if(!folder)folders.push(storageDir);
  const videoDir=path.join(storageDir,'videos');
  const router=createVideoRouter({resolveProvider:()=>provider,fetchUpstream:upstream,storageDir,videoDir,workerIntervalMs});
  routers.push(router);router.start?.();
  const app=express();app.use('/api/video',router);
  const server=app.listen(0,'127.0.0.1');servers.push(server);await new Promise(r=>server.once('listening',r));
  server.once('close',()=>router.close?.());
  return{videoDir,base:`http://127.0.0.1:${server.address().port}/api/video`,storageDir};
}
function form(extra={}) {
  const body=new FormData();for(const[k,v]of Object.entries({model:'MiniMax-H3',prompt:'阳光下，小猫走过花园。',duration:'6',resolution:'768P',aspectRatio:'16:9',clientRequestId:crypto.randomUUID(),...extra}))body.set(k,v);return body;
}
async function post(base, extra={}) { return(await realFetch(base+'/tasks',{method:'POST',body:form(extra)})).json(); }
async function terminal(base,id) {
  for(let i=0;i<80;i++) {
    const t=await(await realFetch(`${base}/tasks/${id}`)).json();if(!['queued','running'].includes(t.status) && t.videoStorage!=='saving')return t;
    await new Promise(r=>setTimeout(r,10));
  }
  assert.fail('task did not reach a terminal state');
}
async function referenceForm() {
  const body=form();body.set('reference',new Blob([await sharp({create:{width:2800,height:1400,channels:3,background:'#ffccaa'}}).png().toBuffer()],{type:'image/png'}),'reference.png');return body;
}

test('uses native video creation with structured parameters and queries the accepted task without chat calls',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);const task=await post(base,{duration:'15',resolution:'2K',aspectRatio:'9:16'});const done=await terminal(base,task.id);
  assert.equal(done.status,'succeeded');assert.equal(done.videoUrl,`/api/video/tasks/${task.id}/video`);assert.equal(done.upstreamTaskId,'native-task-123');
  assert.equal(upstream.calls[0].url,'https://gateway.example/v1/models');
  assert.equal(upstream.calls[0].headers.Authorization,'Bearer test-key');
  assert.equal(upstream.generations().length,1);const request=upstream.generations()[0];
  assert.deepEqual(JSON.parse(request.body),{model:'MiniMax-H3',content:[{type:'text',text:'阳光下，小猫走过花园。'}],duration:15,resolution:'2K',ratio:'9:16'});
  assert.equal(request.url,'https://gateway.example/v2/video_generation');assert.ok(upstream.calls.some(c=>c.url==='https://gateway.example/v1/videos/native-task-123'));
  assert.ok(upstream.calls.every(c=>!c.url.includes('chat/completions')));
});
test('returns the local queued task before the native submission completes',async()=>{
  let release;const gate=new Promise(r=>release=r);const upstream=videoMock({submit:async url=>{await gate;return created(url);}});const{base}=await setup(upstream);
  const response=await realFetch(base+'/tasks',{method:'POST',body:form()});assert.equal(response.status,202);const task=await response.json();assert.equal(task.status,'queued');
  release();assert.equal((await terminal(base,task.id)).status,'succeeded');
});
test('reference image is compressed without cropping and passed as a native first frame',async()=>{
  const upstream=videoMock();const{base,storageDir}=await setup(upstream);const task=await(await realFetch(base+'/tasks',{method:'POST',body:await referenceForm()})).json();const done=await terminal(base,task.id);
  const request=JSON.parse(upstream.generations()[0].body);const image=request.content[1];assert.equal(image.type,'image_url');assert.equal(image.role,'first_frame');assert.equal(request.ratio,'adaptive');assert.equal(done.aspectRatio,'adaptive');
  const bytes=Buffer.from(image.image_url.url.split(',')[1],'base64');const info=await sharp(bytes).metadata();assert.equal(info.width,1920);assert.equal(info.height,960);assert.equal(info.format,'jpeg');
  const saved=await fs.readFile(path.join(storageDir,task.id+'.json'),'utf8');assert.doesNotMatch(saved,/test-key|data:image|base64/);assert.equal(done.hasReference,true);assert.equal(done.fingerprint,undefined);assert.equal(done.clientRequestId,undefined);
});
test('first-frame requests accept the adaptive ratio explicitly',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);const body=await referenceForm();body.set('aspectRatio','adaptive');
  const response=await realFetch(base+'/tasks',{method:'POST',body});assert.equal(response.status,202);const done=await terminal(base,(await response.json()).id);
  assert.equal(done.status,'succeeded');assert.equal(done.aspectRatio,'adaptive');assert.equal(JSON.parse(upstream.generations()[0].body).ratio,'adaptive');
});
test('text-only requests cannot use an adaptive ratio',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);const response=await realFetch(base+'/tasks',{method:'POST',body:form({aspectRatio:'adaptive'})});
  assert.equal(response.status,400);assert.equal(upstream.generations().length,0);
});
test('native queued and running snapshots do not expose unfinished video links',async()=>{
  const states=['queued','in_progress','completed'];let n=0;const upstream=videoMock({poll:async()=>Response.json({status:states[n++],url:'https://media.example.com/final.mp4'})});const{base}=await setup(upstream);const t=await post(base);
  while(!upstream.generations().length)await new Promise(r=>setTimeout(r,5));
  let task;for(let i=0;i<80;i++){task=await(await realFetch(base+'/tasks/'+t.id)).json();if(task.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(task.status,'queued');assert.equal(task.videoUrl,undefined);
  task=await(await realFetch(base+'/tasks/'+t.id)).json();assert.equal(task.status,'running');assert.equal(task.videoUrl,undefined);
  task=await(await realFetch(base+'/tasks/'+t.id)).json();assert.equal(task.status,'succeeded');assert.equal((await terminal(base,t.id)).videoUrl,`/api/video/tasks/${t.id}/video`);assert.equal(upstream.generations().length,1);
});
test('upstream task failure is terminal and preserves the exact error code',async()=>{
  const upstream=videoMock({poll:async()=>Response.json({status:'failed',error:{code:2013,message:"invalid params, unknown model 'minimax-h3' (2013)"}})});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.status,'failed');assert.match(done.detail,/unknown model/);assert.equal(done.upstreamCode,2013);assert.equal(upstream.generations().length,1);
});
async function savedTask(fields) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'studio-history-'));
  folders.push(dir);
  const id=crypto.randomUUID();
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({
    id, model:'MiniMax-H3', status:'running', providerBaseUrl:'https://gateway.example',
    upstreamTaskId:'native-task-123', createdAt:Date.now(), ...fields,
  }));
  return {dir,id};
}
test('legacy H3 responses without a valid video URL remain uncertain',async()=>{
  for(const url of ['', 'javascript:alert(1)']) {
    const {dir,id}=await savedTask({});
    const {base}=await setup(videoMock({poll:()=>legacyCompleted(url)}),dir);
    const done=await terminal(base,id);
    assert.equal(done.status,'uncertain');
    assert.equal(done.videoUrl,undefined);
  }
});
test('same request ID is idempotent; conflicting and concurrent duplicates never generate twice',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);const clientRequestId=crypto.randomUUID();const pair=await Promise.all([post(base,{clientRequestId}),post(base,{clientRequestId})]);assert.equal(pair[0].id,pair[1].id);
  const conflict=await realFetch(base+'/tasks',{method:'POST',body:form({clientRequestId,prompt:'不同画面'})});assert.equal(conflict.status,409);await terminal(base,pair[0].id);assert.equal(upstream.generations().length,1);
});
test('lost local submission responses recover through request ID without another generation',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);const clientRequestId=crypto.randomUUID();const first=await post(base,{clientRequestId});const recovered=await(await realFetch(base+'/requests/'+clientRequestId)).json();assert.equal(first.id,recovered.id);await terminal(base,first.id);assert.equal(upstream.generations().length,1);
});
test('two active native tasks reject a third submission before another paid request',async()=>{
  const upstream=videoMock({poll:async()=>Response.json({status:'in_progress'})});const{base}=await setup(upstream);await post(base);await post(base);const response=await realFetch(base+'/tasks',{method:'POST',body:form()});assert.equal(response.status,429);
  for(let i=0;i<80&&upstream.generations().length<2;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(upstream.generations().length,2);
});
test('invalid inputs, unsupported models and unsupported native resolutions fail before upstream calls',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);
  for(const extra of [{prompt:''},{duration:'0'},{duration:'3'},{duration:'16'},{duration:'4.5'},{duration:''},{model:'gpt-image-2.6-flare'},{aspectRatio:'2:1'},{resolution:'720P'},{resolution:'1080P'},{model:'MiniMax-H3-Lite',resolution:'2K'},{model:'MiniMax-H3-Max',duration:'4'}]) {
    const response=await realFetch(base+'/tasks',{method:'POST',body:form(extra)});assert.equal(response.status,400,JSON.stringify(extra));
  }
  assert.equal(upstream.calls.length,0);
});
test('only models exposed by the current Key may be submitted',async()=>{
  const upstream=videoMock({models:async()=>Response.json({data:[{id:'gpt-image-2.6-flare'}]})});const{base}=await setup(upstream);const r=await realFetch(base+'/tasks',{method:'POST',body:form()});assert.equal(r.status,400);assert.equal(upstream.generations().length,0);
});
test('each H3 uses Wasai for 768P text and native V2 for 480P or 2K',async()=>{
  const upstream=videoMock();const{base}=await setup(upstream);
  for(const model of ['MiniMax-H3','MiniMax-H3-Highspeed','MiniMax-H3-Lite','MiniMax-H3-Max']) {
    for(let seconds=model==='MiniMax-H3-Max'?5:4;seconds<=15;seconds++) {
      const t=await post(base,{model,duration:String(seconds)});assert.equal((await terminal(base,t.id)).status,'succeeded');
      const submit=upstream.generations().at(-1);
      assert.equal(submit.url,'https://gateway.example/v1/videos');
      assert.deepEqual(JSON.parse(submit.body),{
        model, prompt:'阳光下，小猫走过花园。', seconds:String(seconds),size:'1280x768',
        metadata:{resolution:'768P',ratio:'16:9'},
      });
    }
    const resolution=model==='MiniMax-H3'?'2K':'480P';assert.equal((await terminal(base,(await post(base,{model,resolution})).id)).status,'succeeded');
    const native=upstream.generations().at(-1);
    assert.equal(native.url,'https://gateway.example/v2/video_generation');
    assert.equal(JSON.parse(native.body).resolution,resolution);
  }
});
test('native HTTP rejections retain model, status, request ID and error code without retries',async()=>{
  for(const model of ['MiniMax-H3','MiniMax-H3-Lite']) {
    const upstream=videoMock({submit:async()=>new Response(JSON.stringify({error:{message:`invalid params, unknown model '${model.toLowerCase()}' (2013)`,code:2013},request_id:'native-rejection'}),{status:400})});
    const{base}=await setup(upstream);const done=await terminal(base,(await post(base,{model})).id);assert.equal(done.status,'failed');assert.match(done.message,/不识别模型/);assert.equal(done.upstreamCode,2013);assert.equal(done.upstreamStatus,400);assert.equal(done.upstreamRequestId,'native-rejection');assert.equal(upstream.generations().length,1);
  }
});
test('native business errors returned with HTTP 200 are explicit failures',async()=>{
  const upstream=videoMock({submit:async()=>Response.json({base_resp:{status_code:2013,status_msg:'invalid params'}})});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);assert.equal(done.status,'failed');assert.equal(done.upstreamCode,2013);assert.equal(upstream.generations().length,1);
});
test('504, connection loss or missing task ID never trigger another generation',async()=>{
  for(const submit of [async()=>new Response('Tengine 504',{status:504}),async()=>{throw Error('connection lost');},async()=>Response.json({})]) {
    const upstream=videoMock({submit});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);assert.equal(done.status,'uncertain');assert.equal(upstream.generations().length,1);
  }
});
test('read-only query failures keep accepted tasks locked and can recover without another POST',async()=>{
  let count=0;const upstream=videoMock({poll:async()=>++count===1?new Response('temporary outage',{status:503}):completed()});const{base}=await setup(upstream);const first=await post(base);
  let task;for(let i=0;i<80;i++){task=await(await realFetch(base+'/tasks/'+first.id)).json();if(task.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(task.status,'running');assert.match(task.message,/查询/);assert.equal(task.upstreamTaskId,'native-task-123');const done=await terminal(base,first.id);assert.equal(done.status,'succeeded');assert.equal(done.detail,undefined);assert.equal(upstream.generations().length,1);
});
test('native task IDs persist before querying; after restart only GET is used to recover',async()=>{
  const upstream=videoMock({poll:async()=>Response.json({status:'in_progress'})});const{base,storageDir}=await setup(upstream);const first=await post(base);
  let snapshot;for(let i=0;i<80;i++){snapshot=JSON.parse(await fs.readFile(path.join(storageDir,first.id+'.json'),'utf8'));if(snapshot.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(snapshot.upstreamTaskId,'native-task-123');assert.equal(snapshot.providerBaseUrl,'https://gateway.example');
  const recovery=videoMock();const next=await setup(recovery,storageDir);const recovered=await(await realFetch(next.base+'/tasks/'+first.id)).json();assert.equal(recovered.status,'succeeded');await terminal(next.base,first.id);assert.equal(recovery.calls.filter(c=>c.url.endsWith('/v1/videos/native-task-123')).length,1);assert.ok(recovery.calls.every(c=>!c.method||c.method==='GET'));
});
test('legacy interrupted tasks stay uncertain and are never resubmitted after restart',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-legacy-test-'));folders.push(dir);const id=crypto.randomUUID();await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'running',model:'MiniMax-H3',createdAt:Date.now()}));const upstream=videoMock();const{base}=await setup(upstream,dir);assert.equal((await(await realFetch(base+'/tasks/'+id)).json()).status,'uncertain');assert.equal(upstream.calls.length,0);
});
test('changing provider does not send a saved task ID to a different host',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-host-test-'));folders.push(dir);const id=crypto.randomUUID();await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'running',upstreamTaskId:'remote-task',providerBaseUrl:'https://old.example',model:'MiniMax-H3',createdAt:Date.now()}));const upstream=videoMock();const{base}=await setup(upstream,dir);const t=await(await realFetch(base+'/tasks/'+id)).json();assert.equal(t.status,'uncertain');assert.equal(upstream.calls.length,0);
});
test('concurrent local queries share one upstream status request',async()=>{
  let release;const gate=new Promise(r=>release=r);let queries=0;const upstream=videoMock({poll:async()=>{queries++;await gate;return completed();}});const{base,storageDir}=await setup(upstream);const first=await post(base);
  for(let i=0;i<80;i++){const saved=JSON.parse(await fs.readFile(path.join(storageDir,first.id+'.json'),'utf8'));if(saved.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  const reads=[realFetch(base+'/tasks/'+first.id),realFetch(base+'/tasks/'+first.id)];await new Promise(r=>setTimeout(r,20));release();const values=await Promise.all(reads.map(async r=>(await r).json()));assert.ok(values.every(t=>t.status==='succeeded'));assert.equal(queries,1);
});
test('upstream error diagnostics redact credentials, strip HTML and stop reading oversized bodies',async()=>{
  let cancelled=false;const body=Buffer.from('<html><body>request rejected: test-key, Bearer leaked-token, data:image/png;base64,AAAA '+'x'.repeat(20000)+'</body></html>');
  const upstream=videoMock({submit:async()=>new Response(new ReadableStream({start(c){c.enqueue(body);},cancel(){cancelled=true;}}),{status:400})});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.status,'failed');assert.match(done.detail,/request rejected/);assert.ok(done.detail.length<=1000);assert.equal(cancelled,true);assert.doesNotMatch(done.detail,/<html>|test-key|leaked-token|data:image/);
});
test('video URL parsing ignores images and unsafe schemes',()=>{
  assert.deepEqual(extractVideoUrls('![图片](https://media.example.com/image.png) [视频](javascript:alert(1))'),[]);assert.deepEqual(extractVideoUrls({video_url:{url:'https://media.example.com/download?id=123'}}),['https://media.example.com/download?id=123']);
});


test('successful videos are saved locally, expose only local URLs, and support range playback and download',async()=>{
  const upstream=videoMock();const{base,videoDir}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.status,'succeeded');assert.equal(done.videoStorage,'saved');assert.equal(done.videoUrl,`/api/video/tasks/${done.id}/video`);
  assert.doesNotMatch(JSON.stringify(done),/media\.example|signature=complete/);
  assert.deepEqual(await fs.readFile(path.join(videoDir,done.id+'.mp4')),MP4);
  const partial=await realFetch(base+'/tasks/'+done.id+'/video',{headers:{Range:'bytes=0-7'}});
  assert.equal(partial.status,206);assert.equal(partial.headers.get('content-range'),'bytes 0-7/24');assert.match(partial.headers.get('content-type'),/video\/mp4/);assert.deepEqual(Buffer.from(await partial.arrayBuffer()),MP4.subarray(0,8));
  const download=await realFetch(base+'/tasks/'+done.id+'/video?download=1');assert.match(download.headers.get('content-disposition'),/attachment/);assert.deepEqual(Buffer.from(await download.arrayBuffer()),MP4);
  const attempts=upstream.calls.length;await realFetch(base+'/tasks/'+done.id);await realFetch(base+'/tasks/'+done.id+'/video');assert.equal(upstream.calls.length,attempts);
});
test('local videos survive restart and missing media never falls back to a signed upstream URL',async()=>{
  const upstream=videoMock();const{base,storageDir,videoDir}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.videoStorage,'saved');
  const offline=async()=>{throw Error('upstream offline');};const next=await setup(offline,storageDir);
  const stored=await(await realFetch(next.base+'/tasks/'+done.id)).json();assert.equal(stored.videoUrl,`/api/video/tasks/${done.id}/video`);
  assert.deepEqual(Buffer.from(await(await realFetch(next.base+'/tasks/'+done.id+'/video')).arrayBuffer()),MP4);
  await fs.unlink(path.join(videoDir,done.id+'.mp4'));assert.equal((await realFetch(next.base+'/tasks/'+done.id+'/video')).status,404);
});
test('failed downloads do not publish partial files and can retry saving without another generation',async()=>{
  let downloads=0;const upstream=videoMock({media:async()=>++downloads===1?new Response('<html>bad gateway</html>',{status:502}):videoResponse()});
  const{base,videoDir}=await setup(upstream);const failed=await terminal(base,(await post(base)).id);
  assert.equal(failed.status,'succeeded');assert.equal(failed.videoStorage,'failed');assert.equal(failed.videoUrl,undefined);assert.deepEqual(await fs.readdir(videoDir),[]);
  assert.equal((await realFetch(base+'/tasks/'+failed.id+'/video')).status,404);
  await realFetch(base+'/tasks/'+failed.id+'/save',{method:'POST'});
  const recovered=await terminal(base,failed.id);assert.equal(recovered.videoStorage,'saved');assert.equal(upstream.generations().length,1);assert.equal(downloads,2);
});
test('interrupted, truncated and non-video downloads never become playable local files',async()=>{
  const badResponses=[()=>new Response(new ReadableStream({pull(c){c.enqueue(MP4.subarray(0,12));c.error(new Error('connection interrupted'));}}),{headers:{'content-type':'video/mp4'}}),()=>new Response(MP4,{headers:{'content-type':'video/mp4','content-length':String(1024*1024*1024+1)}}),()=>new Response('<html>error</html>',{headers:{'content-type':'text/html'}}),()=>new Response(MP4.subarray(0,12),{headers:{'content-type':'video/mp4','content-length':String(MP4.length)}}),()=>new Response(Buffer.alloc(24),{headers:{'content-type':'video/mp4'}})];
  for(const media of badResponses){const upstream=videoMock({media:async()=>media()});const{base,videoDir}=await setup(upstream);const task=await terminal(base,(await post(base)).id);assert.equal(task.videoStorage,'failed');assert.equal(task.videoUrl,undefined);assert.deepEqual(await fs.readdir(videoDir),[]);}
});
test('legacy completed tasks migrate automatically and background completion saves videos with no browser polling',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-migrate-'));folders.push(dir);const id=crypto.randomUUID();
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'succeeded',videoUrl:'https://media.example.com/old.mp4',model:'MiniMax-H3',createdAt:Date.now()}));
  const upstream=videoMock();const{base,videoDir,storageDir}=await setup(upstream,dir,undefined,15);
  for(let i=0;i<100;i++){try{if((await fs.stat(path.join(videoDir,id+'.mp4'))).size===24)break;}catch{}await new Promise(r=>setTimeout(r,10));}
  assert.deepEqual(await fs.readFile(path.join(videoDir,id+'.mp4')),MP4);
  const pending=await post(base);
  for(let i=0;i<100;i++){const t=JSON.parse(await fs.readFile(path.join(storageDir,pending.id+'.json'),'utf8'));if(t.videoStorage==='saved')break;await new Promise(r=>setTimeout(r,10));}
  assert.deepEqual(await fs.readFile(path.join(videoDir,pending.id+'.mp4')),MP4);assert.equal(upstream.generations().length,1);
});

test('concurrent save requests share one download and never expose a file before completion',async()=>{
  let release;let reads=0;const gate=new Promise(r=>release=r);
  const upstream=videoMock({media:async()=>{reads++;await gate;return videoResponse();}});const{base}=await setup(upstream);const task=await post(base);
  let saving;for(let i=0;i<80;i++){saving=await(await realFetch(base+'/tasks/'+task.id)).json();if(saving.videoStorage==='saving')break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(saving.videoStorage,'saving');assert.equal(saving.videoUrl,undefined);assert.equal((await realFetch(base+'/tasks/'+task.id+'/video')).status,404);
  await Promise.all([realFetch(base+'/tasks/'+task.id+'/save',{method:'POST'}),realFetch(base+'/tasks/'+task.id+'/save',{method:'POST'})]);
  release();const done=await terminal(base,task.id);assert.equal(done.videoStorage,'saved');assert.equal(reads,1);assert.equal(upstream.generations().length,1);
});
test('expired artifact links refresh only the existing task and media requests never receive the API key',async()=>{
  let polls=0;const upstream=videoMock({poll:async()=>legacyCompleted(++polls===1?'https://media.example.com/expired.mp4':'https://media.example.com/refreshed.mp4'),media:async url=>url.endsWith('/expired.mp4')?new Response('expired',{status:403}):videoResponse()});
  const {dir,id}=await savedTask({protocol:'minimax-v2'});
  const{base}=await setup(upstream,dir);const done=await terminal(base,id);assert.equal(done.videoStorage,'saved');assert.equal(polls,2);assert.equal(upstream.generations().length,0);
  const mediaCalls=upstream.calls.filter(c=>c.url.startsWith('https://media.example.com/'));assert.equal(mediaCalls.length,2);assert.ok(mediaCalls.every(c=>!c.headers?.Authorization));
});
test('restart resumes an interrupted local save without submitting another video',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-save-resume-'));folders.push(dir);const id=crypto.randomUUID();
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'succeeded',videoStorage:'saving',upstreamVideoUrl:'https://media.example.com/resume.mp4',model:'MiniMax-H3',createdAt:Date.now()}));
  const upstream=videoMock();const{base}=await setup(upstream,dir);const done=await terminal(base,id);assert.equal(done.videoStorage,'saved');assert.equal(upstream.generations().length,0);
});

const wanCreated = () => Response.json({id:'wan-task-42',status:'queued'},{headers:{'x-oneapi-request-id':'wan-request'}});
const wanStatus = (status, extra={}) => Response.json({id:'wan-task-42',status,...extra});
const wanCompleted = () => wanStatus('completed');
const wanParams = {model:'happywan',duration:'2',resolution:'480P',aspectRatio:'16:9'};

for (const model of ['happywan','wan3.0-video']) {
  const fields = model === 'happywan' ? {metadata:{parameters:{reference_task_type:'auto'}}} : {prompt_extend:false};
  test(model+' submits once and reads status and MP4 through the authenticated Wasai videos API',async()=>{
    const states = ['queued','in_progress','completed'];
    const upstream=videoMock({submit:wanCreated,poll:()=>wanStatus(states.shift())});
    const {base,storageDir}=await setup(upstream);
    const task=await post(base,{...wanParams,model});
    assert.ok(task.id);
    const done=await terminal(base,task.id);
    assert.equal(done.status,'succeeded');
    assert.equal(done.upstreamTaskId,'wan-task-42');
    assert.equal(done.upstreamRequestId,'wan-request');
    assert.equal(done.videoStorage,'saved');
    assert.equal(done.videoUrl,'/api/video/tasks/'+done.id+'/video');
    assert.doesNotMatch(JSON.stringify(done),/test-key|gateway.example\/v1/);
    assert.doesNotMatch(await fs.readFile(path.join(storageDir,done.id+'.json'),'utf8'),/test-key/);
    assert.equal(upstream.generations().length,1);
    const [request]=upstream.generations();
    assert.equal(request.url,'https://gateway.example/v1/videos');
    assert.equal(request.headers['X-DashScope-Async'],undefined);
    assert.deepEqual(JSON.parse(request.body),{
      model, prompt:'阳光下，小猫走过花园。',seconds:'2',resolution:'480P',ratio:'16:9',audio:true,...fields,
    });
    const query=request.url+'/wan-task-42';
    assert.deepEqual(upstream.calls.slice(2).map(c=>c.url),[query,query,query,query+'/content']);
    assert.ok(upstream.calls.slice(2).every(c=>c.method==='GET'));
    assert.ok(upstream.calls.every(c=>c.headers.Authorization==='Bearer test-key'));
  });

  test(model+' compresses the first frame into a top-level media array and can disable audio',async()=>{
    const upstream=videoMock({submit:wanCreated,poll:wanCompleted});
    const {base,storageDir}=await setup(upstream);
    const body=await referenceForm();
    body.set('model',model);body.set('resolution','720P');body.set('duration','30');body.set('audio','false');
    const response=await realFetch(base+'/tasks',{method:'POST',body});
    assert.equal(response.status,202);
    const done=await terminal(base,(await response.json()).id);
    assert.equal(done.videoStorage,'saved');
    const {media,...payload}=JSON.parse(upstream.generations()[0].body);
    assert.deepEqual(payload,{model,prompt:'阳光下，小猫走过花园。',ratio:'adaptive',resolution:'720P',seconds:'30',audio:false,...fields});
    assert.equal(media.length,1);
    assert.equal(media[0].type,'first_frame');
    assert.match(media[0].url,/^data:image\/jpeg;base64,/);
    const meta=await sharp(Buffer.from(media[0].url.split(',')[1],'base64')).metadata();
    assert.equal(meta.width,1920);
    assert.equal(meta.height,960);
    assert.doesNotMatch(await fs.readFile(path.join(storageDir,done.id+'.json'),'utf8'),/data:image|test-key/);
  });
}
test('H3 muted text uses V2 and the Wasai content endpoint, with no extra generation',async()=>{
  const upstream=videoMock();
  const {base}=await setup(upstream);
  const task=await post(base,{audio:'false'});
  const done=await terminal(base,task.id);
  assert.equal(done.videoStorage,'saved');
  assert.equal(upstream.generations().length,1);
  const [request]=upstream.generations();
  assert.equal(request.url,'https://gateway.example/v2/video_generation');
  assert.equal(JSON.parse(request.body).generate_audio,false);
  assert.equal(upstream.calls.at(-1).url,'https://gateway.example/v1/videos/native-task-123/content');
});
test('video validation applies limits per model before contacting the gateway',async()=>{
  const upstream=videoMock({submit:wanCreated,poll:wanCompleted});
  const {base}=await setup(upstream);
  for (const extra of [{duration:'1'}, {duration:'46'}, {model:'wan3.0-video',duration:'31'}, {resolution:'768P'}, {resolution:'2K'}, {model:'wan2.7-image'}, {audio:'other'}, {aspectRatio:'2:3'}]) {
    const res=await realFetch(base+'/tasks',{method:'POST',body:form({...wanParams,...extra})});
    assert.equal(res.status,400,JSON.stringify(extra));
  }
  assert.equal(upstream.calls.length,0);
  const res=await realFetch(base+'/tasks',{method:'POST',body:form({...wanParams,resolution:'1080P',duration:'45',aspectRatio:'21:9'})});
  assert.equal(res.status,202);
  const done=await terminal(base,(await res.json()).id);
  assert.equal(done.status,'succeeded');
  const {seconds,resolution,ratio}=JSON.parse(upstream.generations()[0].body);
  assert.deepEqual({seconds,resolution,ratio},{seconds:'45',resolution:'1080P',ratio:'21:9'});
});
test('a Wan model unavailable to the current key is rejected without generation',async()=>{
  const upstream=videoMock({models:()=>Response.json({data:[{id:'MiniMax-H3'}]})});
  const {base}=await setup(upstream);
  const res=await realFetch(base+'/tasks',{method:'POST',body:form(wanParams)});
  assert.equal(res.status,400);
  assert.match((await res.json()).message,/未授权/);
  assert.equal(upstream.generations().length,0);
});
test('Wan 503 keeps the gateway request ID for investigation and does not retry',async()=>{
  const upstream=videoMock({submit:()=>Response.json({
    code:'ServiceUnavailable',message:'Task request failed',request_id:'gateway-trace-503',
  },{status:503})});
  const {base}=await setup(upstream);
  const task=await post(base,wanParams);
  const done=await terminal(base,task.id);
  assert.equal(done.status,'uncertain');
  assert.equal(done.upstreamStatus,503);
  assert.equal(done.upstreamCode,'ServiceUnavailable');
  assert.equal(done.upstreamRequestId,'gateway-trace-503');
  assert.equal(done.upstreamTaskId,undefined);
  assert.match(done.message,/503.*未返回任务编号.*请求编号/);
  await realFetch(base+'/tasks/'+task.id);
  assert.equal(upstream.generations().length,1);
  assert.equal(upstream.calls.length,2);
});
test('Wasai uses only the authenticated content route even when diagnostics contain links',async()=>{
  const upstream=videoMock({submit:wanCreated,poll:()=>wanStatus('completed',{
    message:'see https://media.example.com/example.mp4',
  })});
  const {base}=await setup(upstream);
  const done=await terminal(base,(await post(base,wanParams)).id);
  assert.equal(done.videoStorage,'saved');
  assert.equal(upstream.calls.at(-1).url,'https://gateway.example/v1/videos/wan-task-42/content');
  assert.equal(upstream.calls.some(c=>c.url.includes('media.example.com')),false);
});
test('Wan business failures remain terminal and expose a redacted reason without another submission',async()=>{
  for (const stage of ['submit','query']) {
    const error={code:'DataInspectionFailed',message:'test-key 拒绝处理'};
    const upstream=videoMock({submit:()=>stage==='submit'?Response.json(error):wanCreated(),poll:()=>wanStatus('failed',{error})});
    const {base}=await setup(upstream);
    const task=await post(base,wanParams);
    assert.ok(task.id);
    const done=await terminal(base,task.id);
    assert.equal(done.status,'failed');
    assert.equal(done.upstreamCode,'DataInspectionFailed');
    assert.match(done.detail,/拒绝处理/);
    assert.doesNotMatch(JSON.stringify(done),/test-key/);
    assert.equal(upstream.generations().length,1);
  }
});
test('legacy DashScope tasks retain their original polling and signed URL refresh after restart',async()=>{
  const {dir,id}=await savedTask({protocol:'dashscope',model:'happywan',upstreamTaskId:'wan-task-42'});
  let reads=0;
  const recovery=videoMock({poll:()=>Response.json({output:{task_status:'SUCCEEDED',video_url:'https://media.example.com/movie.mp4?part='+reads}}),media:()=>++reads===1?new Response(null,{status:403}):videoResponse()});
  const next=await setup(recovery,dir);
  const done=await terminal(next.base,id);
  assert.equal(done.videoStorage,'saved');
  assert.equal(recovery.generations().length,0);
  assert.equal(recovery.calls.filter(c=>c.url==='https://gateway.example/api/v1/tasks/wan-task-42').length,2);
});
test('Wasai download strips credentials on a redirect and ignores a persisted untrusted source',async()=>{
  const {dir,id}=await savedTask({protocol:'wasai',status:'succeeded',model:'happywan',upstreamVideoUrl:'https://media.example.com/untrusted.mp4'});
  const upstream=videoMock({media:url=>url.endsWith('/content') ? Response.redirect('https://media.example.com/real.mp4?signature=only-here') : videoResponse()});
  const {base}=await setup(upstream,dir);
  const done=await terminal(base,id);
  assert.equal(done.videoStorage,'saved');
  assert.equal(upstream.calls.length,2);
  assert.equal(upstream.calls[0].url,'https://gateway.example/v1/videos/native-task-123/content');
  assert.equal(upstream.calls[0].redirect,'manual');
  assert.equal(upstream.calls[0].headers.Authorization,'Bearer test-key');
  assert.equal(upstream.calls[1].url,'https://media.example.com/real.mp4?signature=only-here');
  assert.equal(upstream.calls[1].headers?.Authorization,undefined);
  assert.doesNotMatch(await fs.readFile(path.join(dir,id+'.json'),'utf8'),/only-here|test-key/);
});
test('Wasai restart cannot download with a different provider or resubmit',async()=>{
  const {dir,id}=await savedTask({protocol:'wasai',status:'succeeded',model:'happywan',providerBaseUrl:'https://other.example'});
  const upstream=videoMock();
  const {base}=await setup(upstream,dir);
  const done=await terminal(base,id);
  assert.equal(done.videoStorage,'failed');
  assert.equal(upstream.calls.length,0);
});
test('Wan rejects a first frame too small for the model before any upstream call',async()=>{
  const upstream=videoMock({submit:wanCreated,poll:wanCompleted});
  const {base}=await setup(upstream);
  const body=form(wanParams);
  const png=await sharp({create:{width:100,height:220,channels:3,background:'#ffeedd'}}).png().toBuffer();
  body.set('reference',new Blob([png],{type:'image/png'}),'small.png');
  const res=await realFetch(base+'/tasks',{method:'POST',body});
  assert.equal(res.status,400);
  assert.match((await res.json()).message,/240/);
  assert.equal(upstream.calls.length,0);
});
test('a newly advertised Videos API model can use its own defaults and cannot receive unverified options',async()=>{
  const model='new-model';
  const upstream=videoMock({models:()=>Response.json({data:[{id:model,supported_endpoint_types:['video-generation']}]})});
  const {base}=await setup(upstream);
  const body=form({model});
  assert.equal((await realFetch(base+'/tasks',{method:'POST',body})).status,400);
  for(const key of ['resolution','duration','aspectRatio']) body.delete(key);
  body.set('model','text-only');
  assert.equal((await realFetch(base+'/tasks',{method:'POST',body})).status,400);
  body.set('model',model);
  const response=await realFetch(base+'/tasks',{method:'POST',body});
  assert.equal(response.status,202);
  const done=await terminal(base,(await response.json()).id);
  assert.equal(done.videoStorage,'saved');
  assert.equal(done.model,model);
  assert.equal(done.duration,undefined);
  assert.equal(upstream.generations().length,1);
  assert.equal(upstream.generations()[0].url,'https://gateway.example/v1/videos');
  assert.deepEqual(JSON.parse(upstream.generations()[0].body),{model,prompt:'阳光下，小猫走过花园。'});
});
test('audio choice is part of the submission identity',async()=>{
  const upstream=videoMock();
  const {base}=await setup(upstream);
  const clientRequestId=crypto.randomUUID();
  const task=await post(base,{clientRequestId});
  const retry=await post(base,{clientRequestId,audio:'true'});
  assert.equal(task.id,retry.id);
  const conflict=await realFetch(base+'/tasks',{method:'POST',body:form({clientRequestId,audio:'false'})});
  assert.equal(conflict.status,409);
  await terminal(base,task.id);
  assert.equal(upstream.generations().length,1);
});
test('Wasai artifact errors include only the status and gateway code, and save can be retried without generating',async()=>{
  let downloads=0;
  const upstream=videoMock({media:()=>++downloads===1
    ? Response.json({error:{code:'artifact_upstream_auth_failed',message:'test-key https://media.example.com/?signed=private'}},{status:502})
    : videoResponse()});
  const {base,storageDir}=await setup(upstream);
  const task=await post(base);
  const done=await terminal(base,task.id);
  assert.equal(done.status,'succeeded');
  assert.equal(done.videoStorage,'failed');
  assert.match(done.videoStorageError,/502.*artifact_upstream_auth_failed/);
  assert.doesNotMatch(JSON.stringify(done),/test-key|signed=private/);
  const restarted=await setup(upstream,storageDir);
  const afterRestart=await terminal(restarted.base,task.id);
  assert.equal(afterRestart.videoStorage,'failed');
  assert.equal(downloads,1);
  await realFetch(restarted.base+'/tasks/'+task.id+'/save',{method:'POST'});
  assert.equal((await terminal(restarted.base,task.id)).videoStorage,'saved');
  assert.equal(downloads,2);
  assert.equal(upstream.generations().length,1);
});

const toolCatalog = () => Response.json({data:['MiniMax-H3','MiniMax-H3-Context-IR','MiniMax-H3-Regeneration'].map(id=>({id}))});
test('H3 Context IR creates a prompt only, durable across restart and never downloads a video',async()=>{
  const calls=[];
  const upstream=async (url,opts)=>{
    calls.push(url);
    if(url.endsWith('/v1/models'))return toolCatalog();
    if(url.endsWith('/v2/h3_context_ir')){
      assert.deepEqual(JSON.parse(opts.body),{model:'MiniMax-H3',content:[{type:'text',text:'水波'}],duration:4,ratio:'16:9'});
      return Response.json({task_id:'prompt1'});
    }
    assert.ok(url.endsWith('/v2/query/video_generation/prompt1'));
    return Response.json({task:{status:'succeeded',content:{prompt:'日光穿过薄雾。'}}});
  };
  const {base,storageDir}=await setup(upstream);
  const data={model:'MiniMax-H3-Context-IR',prompt:'水波',duration:'4',aspectRatio:'16:9',clientRequestId:crypto.randomUUID()};
  const body=()=>{const f=new FormData();for(const [k,v] of Object.entries(data))f.set(k,v);return f;};
  const t=await(await realFetch(base+'/tasks',{method:'POST',body:body()})).json();
  assert.ok(t.id,t.message);
  const result=await terminal(base,t.id);
  assert.equal(result.output,'日光穿过薄雾。');assert.equal(result.videoStorage,undefined);
  assert.equal((await realFetch(base+'/tasks/'+t.id+'/save',{method:'POST'})).status,409);
  const restart=await setup(upstream,storageDir);
  assert.equal((await terminal(restart.base,t.id)).output,result.output);
  assert.equal((await realFetch(restart.base+'/tasks',{method:'POST',body:body()})).status,200);
  assert.equal(calls.length,3);
});
test('regeneration is a new task linked to a completed H3 source, never overwrites the original',async()=>{
  const upstream=videoMock({models:toolCatalog});
  const calls=[];
  const {base}=await setup(async(url,options)=>{
    if(url.endsWith('/v2/video_regeneration')){calls.push(JSON.parse(options.body));return Response.json({task_id:'upgrade1'});}
    return upstream(url,options);
  });
  const submit=async id=>{
    const data=new FormData();data.set('model','MiniMax-H3-Regeneration');data.set('clientRequestId',crypto.randomUUID());data.set('sourceId',id);
    return realFetch(base+'/tasks',{method:'POST',body:data});
  };
  assert.equal((await submit(crypto.randomUUID())).status,400);
  const first=await post(base);await terminal(base,first.id);
  const second=await(await submit(first.id)).json();assert.ok(second.id,second.message);
  const result=await terminal(base,second.id);
  assert.deepEqual(calls,[{model:'MiniMax-H3',resolution:'2K',source_task_id:'native-task-123'}]);
  assert.equal(result.resolution,'2K');assert.equal(result.videoStorage,'saved');
  assert.equal((await terminal(base,first.id)).resolution,'768P');
  assert.equal((await submit(second.id)).status,400);
});

test('a regeneration missing from the Videos API can be read via the H3 task API without resubmission', async () => {
  let creates = 0;
  const upstream = videoMock({
    models: toolCatalog,
    poll: url => {
      if (url.endsWith('/v1/videos/regen2')) return Response.json({}, {status:404});
      if (url.endsWith('/v2/query/video_generation/regen2')) return legacyCompleted('https://media.example.com/new.mp4');
      return completed();
    },
  });
  const {base} = await setup((url, options) => {
    if (url.endsWith('/v2/video_regeneration')) {
      creates++;
      return Response.json({task_id:'regen2'});
    }
    return upstream(url, options);
  });
  const source = await terminal(base, (await post(base)).id);
  const body = new FormData();
  body.set('model', 'MiniMax-H3-Regeneration');
  body.set('clientRequestId', crypto.randomUUID());
  body.set('sourceId', source.id);
  const res = await realFetch(base+'/tasks', {method:'POST',body});
  const task = await terminal(base,(await res.json()).id);
  assert.equal(task.videoStorage, 'saved');
  assert.ok(upstream.calls.some(c=>c.url.endsWith('/v2/query/video_generation/regen2')));
  const download = upstream.calls.find(c=>c.url==='https://media.example.com/new.mp4');
  assert.ok(download);
  assert.equal(download.headers?.Authorization, undefined);
  assert.equal(creates, 1);
});
