const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const sharp = require('sharp');
const { createMiniMaxVideoRouter, extractVideoUrls } = require('../minimax-video');
const realFetch = global.fetch;
const servers = [], folders = [], routers = [];
const MP4 = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex');
const videoResponse = () => new Response(MP4, {headers:{'content-type':'video/mp4','content-length':String(MP4.length)}});
after(async () => {
  await Promise.all(routers.map(router=>router.close?.()));
  await Promise.all(servers.map(s => new Promise(r => s.close(r))));
  await Promise.all(folders.map(p => fs.rm(p, { recursive: true, force: true })));
});
const catalog = () => Response.json({data:['MiniMax-H3','MiniMax-H3-Highspeed','MiniMax-H3-Lite','MiniMax-H3-Max','MiniMax-H3-Image','gpt-image-2.6-flare'].map(id=>({id}))});
const created = () => Response.json({task_id:'native-task-123'});
const completed = (url='https://media.example.com/download?signature=complete') => Response.json({task:{id:'native-task-123',status:'succeeded',content:{url}}});
function nativeMock({ submit = async()=>created(), poll = async()=>completed(), models = async()=>catalog(), media = async()=>videoResponse() } = {}) {
  const calls=[];
  const upstream=async(url,options={})=>{
    calls.push({url:String(url),...options});
    if(String(url).endsWith('/v1/models'))return models(url,options);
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
  const router=createMiniMaxVideoRouter({resolveProvider:()=>provider,fetchUpstream:upstream,storageDir,videoDir,workerIntervalMs});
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

test('catalog selects H3 video models without exposing keys or image models',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);const value=await(await realFetch(base+'/models')).json();
  assert.deepEqual(value.models,['MiniMax-H3','MiniMax-H3-Highspeed','MiniMax-H3-Lite','MiniMax-H3-Max']);assert.ok(!JSON.stringify(value).includes('test-key'));
  assert.equal(upstream.calls[0].headers.Authorization,'Bearer test-key');
});
test('uses native video creation with structured parameters and queries the accepted task without chat calls',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);const task=await post(base,{duration:'15',resolution:'2K',aspectRatio:'9:16'});const done=await terminal(base,task.id);
  assert.equal(done.status,'succeeded');assert.equal(done.videoUrl,`/api/video/tasks/${task.id}/video`);assert.equal(done.upstreamTaskId,'native-task-123');
  assert.equal(upstream.generations().length,1);const request=upstream.generations()[0];
  assert.deepEqual(JSON.parse(request.body),{model:'MiniMax-H3',content:[{type:'text',text:'阳光下，小猫走过花园。'}],duration:15,resolution:'2K',ratio:'9:16'});
  assert.equal(request.url,'https://gateway.example/v2/video_generation');assert.ok(upstream.calls.some(c=>c.url==='https://gateway.example/v2/query/video_generation/native-task-123'));
  assert.ok(upstream.calls.every(c=>!c.url.includes('chat/completions')));
});
test('returns the local queued task before the native submission completes',async()=>{
  let release;const gate=new Promise(r=>release=r);const upstream=nativeMock({submit:async()=>{await gate;return created();}});const{base}=await setup(upstream);
  const response=await realFetch(base+'/tasks',{method:'POST',body:form()});assert.equal(response.status,202);const task=await response.json();assert.equal(task.status,'queued');
  release();assert.equal((await terminal(base,task.id)).status,'succeeded');
});
test('reference image is compressed without cropping and passed as a native first frame',async()=>{
  const upstream=nativeMock();const{base,storageDir}=await setup(upstream);const task=await(await realFetch(base+'/tasks',{method:'POST',body:await referenceForm()})).json();const done=await terminal(base,task.id);
  const request=JSON.parse(upstream.generations()[0].body);const image=request.content[1];assert.equal(image.type,'image_url');assert.equal(image.role,'first_frame');assert.equal(request.ratio,'adaptive');assert.equal(done.aspectRatio,'adaptive');
  const bytes=Buffer.from(image.image_url.url.split(',')[1],'base64');const info=await sharp(bytes).metadata();assert.equal(info.width,1920);assert.equal(info.height,960);assert.equal(info.format,'jpeg');
  const saved=await fs.readFile(path.join(storageDir,task.id+'.json'),'utf8');assert.doesNotMatch(saved,/test-key|data:image|base64/);assert.equal(done.hasReference,true);assert.equal(done.fingerprint,undefined);assert.equal(done.clientRequestId,undefined);
});
test('first-frame requests accept the adaptive ratio explicitly',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);const body=await referenceForm();body.set('aspectRatio','adaptive');
  const response=await realFetch(base+'/tasks',{method:'POST',body});assert.equal(response.status,202);const done=await terminal(base,(await response.json()).id);
  assert.equal(done.status,'succeeded');assert.equal(done.aspectRatio,'adaptive');assert.equal(JSON.parse(upstream.generations()[0].body).ratio,'adaptive');
});
test('text-only requests cannot use an adaptive ratio',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);const response=await realFetch(base+'/tasks',{method:'POST',body:form({aspectRatio:'adaptive'})});
  assert.equal(response.status,400);assert.equal(upstream.generations().length,0);
});
test('native queued and running snapshots do not expose unfinished video links',async()=>{
  const states=['queued','running','succeeded'];let n=0;const upstream=nativeMock({poll:async()=>Response.json({task:{status:states[n++],content:{url:'https://media.example.com/final.mp4'}}})});const{base}=await setup(upstream);const t=await post(base);
  while(!upstream.generations().length)await new Promise(r=>setTimeout(r,5));
  let task;for(let i=0;i<80;i++){task=await(await realFetch(base+'/tasks/'+t.id)).json();if(task.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(task.status,'queued');assert.equal(task.videoUrl,undefined);
  task=await(await realFetch(base+'/tasks/'+t.id)).json();assert.equal(task.status,'running');assert.equal(task.videoUrl,undefined);
  task=await(await realFetch(base+'/tasks/'+t.id)).json();assert.equal(task.status,'succeeded');assert.equal((await terminal(base,t.id)).videoUrl,`/api/video/tasks/${t.id}/video`);assert.equal(upstream.generations().length,1);
});
test('upstream task failure is terminal and preserves the exact error code',async()=>{
  const upstream=nativeMock({poll:async()=>Response.json({task:{status:'failed',error:{code:2013,message:"invalid params, unknown model 'minimax-h3' (2013)"}}})});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.status,'failed');assert.match(done.detail,/unknown model/);assert.equal(done.upstreamCode,2013);assert.equal(upstream.generations().length,1);
});
test('succeeded responses without a valid video URL remain uncertain rather than claiming success',async()=>{
  for(const url of ['', 'javascript:alert(1)']) {
    const{base}=await setup(nativeMock({poll:async()=>completed(url)}));const done=await terminal(base,(await post(base)).id);assert.equal(done.status,'uncertain');assert.equal(done.videoUrl,undefined);
  }
});
test('same request ID is idempotent; conflicting and concurrent duplicates never generate twice',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);const clientRequestId=crypto.randomUUID();const pair=await Promise.all([post(base,{clientRequestId}),post(base,{clientRequestId})]);assert.equal(pair[0].id,pair[1].id);
  const conflict=await realFetch(base+'/tasks',{method:'POST',body:form({clientRequestId,prompt:'不同画面'})});assert.equal(conflict.status,409);await terminal(base,pair[0].id);assert.equal(upstream.generations().length,1);
});
test('lost local submission responses recover through request ID without another generation',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);const clientRequestId=crypto.randomUUID();const first=await post(base,{clientRequestId});const recovered=await(await realFetch(base+'/requests/'+clientRequestId)).json();assert.equal(first.id,recovered.id);await terminal(base,first.id);assert.equal(upstream.generations().length,1);
});
test('two active native tasks reject a third submission before another paid request',async()=>{
  const upstream=nativeMock({poll:async()=>Response.json({task:{status:'running'}})});const{base}=await setup(upstream);await post(base);await post(base);const response=await realFetch(base+'/tasks',{method:'POST',body:form()});assert.equal(response.status,429);
  for(let i=0;i<80&&upstream.generations().length<2;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(upstream.generations().length,2);
});
test('invalid inputs, unsupported models and unsupported native resolutions fail before upstream calls',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);
  for(const extra of [{prompt:''},{duration:'0'},{duration:'3'},{duration:'16'},{duration:'4.5'},{duration:''},{model:'gpt-image-2.6-flare'},{aspectRatio:'2:1'},{resolution:'720P'},{resolution:'1080P'},{model:'MiniMax-H3-Lite',resolution:'2K'},{model:'MiniMax-H3-Max',duration:'4'}]) {
    const response=await realFetch(base+'/tasks',{method:'POST',body:form(extra)});assert.equal(response.status,400,JSON.stringify(extra));
  }
  assert.equal(upstream.calls.length,0);
});
test('only models exposed by the current Key may be submitted',async()=>{
  const upstream=nativeMock({models:async()=>Response.json({data:[{id:'gpt-image-2.6-flare'}]})});const{base}=await setup(upstream);const r=await realFetch(base+'/tasks',{method:'POST',body:form()});assert.equal(r.status,400);assert.equal(upstream.generations().length,0);
});
test('supported native durations and resolutions are forwarded as actual fields for each model',async()=>{
  const upstream=nativeMock();const{base}=await setup(upstream);
  for(const model of ['MiniMax-H3','MiniMax-H3-Highspeed','MiniMax-H3-Lite','MiniMax-H3-Max']) {
    for(let seconds=model==='MiniMax-H3-Max'?5:4;seconds<=15;seconds++) {
      const t=await post(base,{model,duration:String(seconds)});assert.equal((await terminal(base,t.id)).status,'succeeded');const request=JSON.parse(upstream.generations().at(-1).body);assert.equal(request.duration,seconds);assert.equal(request.model,model);assert.equal(request.resolution,'768P');
    }
    const resolution=model==='MiniMax-H3'?'2K':'480P';assert.equal((await terminal(base,(await post(base,{model,resolution})).id)).status,'succeeded');
    assert.equal(JSON.parse(upstream.generations().at(-1).body).resolution,resolution);
  }
});
test('native HTTP rejections retain model, status, request ID and error code without retries',async()=>{
  for(const model of ['MiniMax-H3','MiniMax-H3-Lite']) {
    const upstream=nativeMock({submit:async()=>new Response(JSON.stringify({error:{message:`invalid params, unknown model '${model.toLowerCase()}' (2013)`,code:2013},request_id:'native-rejection'}),{status:400})});
    const{base}=await setup(upstream);const done=await terminal(base,(await post(base,{model})).id);assert.equal(done.status,'failed');assert.match(done.message,/不识别模型/);assert.equal(done.upstreamCode,2013);assert.equal(done.upstreamStatus,400);assert.equal(done.upstreamRequestId,'native-rejection');assert.equal(upstream.generations().length,1);
  }
});
test('native business errors returned with HTTP 200 are explicit failures',async()=>{
  const upstream=nativeMock({submit:async()=>Response.json({base_resp:{status_code:2013,status_msg:'invalid params'}})});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);assert.equal(done.status,'failed');assert.equal(done.upstreamCode,2013);assert.equal(upstream.generations().length,1);
});
test('504, connection loss or missing task ID never trigger another generation',async()=>{
  for(const submit of [async()=>new Response('Tengine 504',{status:504}),async()=>{throw Error('connection lost');},async()=>Response.json({})]) {
    const upstream=nativeMock({submit});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);assert.equal(done.status,'uncertain');assert.equal(upstream.generations().length,1);
  }
});
test('read-only query failures keep accepted tasks locked and can recover without another POST',async()=>{
  let count=0;const upstream=nativeMock({poll:async()=>++count===1?new Response('temporary outage',{status:503}):completed()});const{base}=await setup(upstream);const first=await post(base);
  let task;for(let i=0;i<80;i++){task=await(await realFetch(base+'/tasks/'+first.id)).json();if(task.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(task.status,'running');assert.match(task.message,/查询/);assert.equal(task.upstreamTaskId,'native-task-123');const done=await terminal(base,first.id);assert.equal(done.status,'succeeded');assert.equal(done.detail,undefined);assert.equal(upstream.generations().length,1);
});
test('native task IDs persist before querying; after restart only GET is used to recover',async()=>{
  const upstream=nativeMock({poll:async()=>Response.json({task:{status:'running'}})});const{base,storageDir}=await setup(upstream);const first=await post(base);
  let snapshot;for(let i=0;i<80;i++){snapshot=JSON.parse(await fs.readFile(path.join(storageDir,first.id+'.json'),'utf8'));if(snapshot.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(snapshot.upstreamTaskId,'native-task-123');assert.equal(snapshot.providerBaseUrl,'https://gateway.example');
  const recovery=nativeMock();const next=await setup(recovery,storageDir);const recovered=await(await realFetch(next.base+'/tasks/'+first.id)).json();assert.equal(recovered.status,'succeeded');await terminal(next.base,first.id);assert.equal(recovery.calls.filter(c=>c.url.includes('/v2/query/')).length,1);assert.ok(recovery.calls.every(c=>!c.method||c.method==='GET'));
});
test('legacy interrupted tasks stay uncertain and are never resubmitted after restart',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-legacy-test-'));folders.push(dir);const id=crypto.randomUUID();await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'running',model:'MiniMax-H3',createdAt:Date.now()}));const upstream=nativeMock();const{base}=await setup(upstream,dir);assert.equal((await(await realFetch(base+'/tasks/'+id)).json()).status,'uncertain');assert.equal(upstream.calls.length,0);
});
test('changing provider does not send a saved task ID to a different host',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-host-test-'));folders.push(dir);const id=crypto.randomUUID();await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'running',upstreamTaskId:'remote-task',providerBaseUrl:'https://old.example',model:'MiniMax-H3',createdAt:Date.now()}));const upstream=nativeMock();const{base}=await setup(upstream,dir);const t=await(await realFetch(base+'/tasks/'+id)).json();assert.equal(t.status,'uncertain');assert.equal(upstream.calls.length,0);
});
test('concurrent local queries share one upstream status request',async()=>{
  let release;const gate=new Promise(r=>release=r);let queries=0;const upstream=nativeMock({poll:async()=>{queries++;await gate;return completed();}});const{base,storageDir}=await setup(upstream);const first=await post(base);
  for(let i=0;i<80;i++){const saved=JSON.parse(await fs.readFile(path.join(storageDir,first.id+'.json'),'utf8'));if(saved.upstreamTaskId)break;await new Promise(r=>setTimeout(r,5));}
  const reads=[realFetch(base+'/tasks/'+first.id),realFetch(base+'/tasks/'+first.id)];await new Promise(r=>setTimeout(r,20));release();const values=await Promise.all(reads.map(async r=>(await r).json()));assert.ok(values.every(t=>t.status==='succeeded'));assert.equal(queries,1);
});
test('upstream error diagnostics redact credentials, strip HTML and stop reading oversized bodies',async()=>{
  let cancelled=false;const body=Buffer.from('<html><body>request rejected: test-key, Bearer leaked-token, data:image/png;base64,AAAA '+'x'.repeat(20000)+'</body></html>');
  const upstream=nativeMock({submit:async()=>new Response(new ReadableStream({start(c){c.enqueue(body);},cancel(){cancelled=true;}}),{status:400})});const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.status,'failed');assert.match(done.detail,/request rejected/);assert.ok(done.detail.length<=1000);assert.equal(cancelled,true);assert.doesNotMatch(done.detail,/<html>|test-key|leaked-token|data:image/);
});
test('video URL parsing ignores images and unsafe schemes',()=>{
  assert.deepEqual(extractVideoUrls('![图片](https://media.example.com/image.png) [视频](javascript:alert(1))'),[]);assert.deepEqual(extractVideoUrls({video_url:{url:'https://media.example.com/download?id=123'}}),['https://media.example.com/download?id=123']);
});


test('successful videos are saved locally, expose only local URLs, and support range playback and download',async()=>{
  const upstream=nativeMock();const{base,videoDir}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.status,'succeeded');assert.equal(done.videoStorage,'saved');assert.equal(done.videoUrl,`/api/video/tasks/${done.id}/video`);
  assert.doesNotMatch(JSON.stringify(done),/media\.example|signature=complete/);
  assert.deepEqual(await fs.readFile(path.join(videoDir,done.id+'.mp4')),MP4);
  const partial=await realFetch(base+'/tasks/'+done.id+'/video',{headers:{Range:'bytes=0-7'}});
  assert.equal(partial.status,206);assert.equal(partial.headers.get('content-range'),'bytes 0-7/24');assert.match(partial.headers.get('content-type'),/video\/mp4/);assert.deepEqual(Buffer.from(await partial.arrayBuffer()),MP4.subarray(0,8));
  const download=await realFetch(base+'/tasks/'+done.id+'/video?download=1');assert.match(download.headers.get('content-disposition'),/attachment/);assert.deepEqual(Buffer.from(await download.arrayBuffer()),MP4);
  const attempts=upstream.calls.length;await realFetch(base+'/tasks/'+done.id);await realFetch(base+'/tasks/'+done.id+'/video');assert.equal(upstream.calls.length,attempts);
});
test('local videos survive restart and missing media never falls back to a signed upstream URL',async()=>{
  const upstream=nativeMock();const{base,storageDir,videoDir}=await setup(upstream);const done=await terminal(base,(await post(base)).id);
  assert.equal(done.videoStorage,'saved');
  const offline=async()=>{throw Error('upstream offline');};const next=await setup(offline,storageDir);
  const stored=await(await realFetch(next.base+'/tasks/'+done.id)).json();assert.equal(stored.videoUrl,`/api/video/tasks/${done.id}/video`);
  assert.deepEqual(Buffer.from(await(await realFetch(next.base+'/tasks/'+done.id+'/video')).arrayBuffer()),MP4);
  await fs.unlink(path.join(videoDir,done.id+'.mp4'));assert.equal((await realFetch(next.base+'/tasks/'+done.id+'/video')).status,404);
});
test('failed downloads do not publish partial files and can retry saving without another generation',async()=>{
  let downloads=0;const upstream=nativeMock({media:async()=>++downloads===1?new Response('<html>bad gateway</html>',{status:502}):videoResponse()});
  const{base,videoDir}=await setup(upstream);const failed=await terminal(base,(await post(base)).id);
  assert.equal(failed.status,'succeeded');assert.equal(failed.videoStorage,'failed');assert.equal(failed.videoUrl,undefined);assert.deepEqual(await fs.readdir(videoDir),[]);
  assert.equal((await realFetch(base+'/tasks/'+failed.id+'/video')).status,404);
  await realFetch(base+'/tasks/'+failed.id+'/save',{method:'POST'});
  const recovered=await terminal(base,failed.id);assert.equal(recovered.videoStorage,'saved');assert.equal(upstream.generations().length,1);assert.equal(downloads,2);
});
test('interrupted, truncated and non-video downloads never become playable local files',async()=>{
  const badResponses=[()=>new Response(new ReadableStream({pull(c){c.enqueue(MP4.subarray(0,12));c.error(new Error('connection interrupted'));}}),{headers:{'content-type':'video/mp4'}}),()=>new Response(MP4,{headers:{'content-type':'video/mp4','content-length':String(1024*1024*1024+1)}}),()=>new Response('<html>error</html>',{headers:{'content-type':'text/html'}}),()=>new Response(MP4.subarray(0,12),{headers:{'content-type':'video/mp4','content-length':String(MP4.length)}}),()=>new Response(Buffer.alloc(24),{headers:{'content-type':'video/mp4'}})];
  for(const media of badResponses){const upstream=nativeMock({media:async()=>media()});const{base,videoDir}=await setup(upstream);const task=await terminal(base,(await post(base)).id);assert.equal(task.videoStorage,'failed');assert.equal(task.videoUrl,undefined);assert.deepEqual(await fs.readdir(videoDir),[]);}
});
test('legacy completed tasks migrate automatically and background completion saves videos with no browser polling',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-migrate-'));folders.push(dir);const id=crypto.randomUUID();
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'succeeded',videoUrl:'https://media.example.com/old.mp4',model:'MiniMax-H3',createdAt:Date.now()}));
  const upstream=nativeMock();const{base,videoDir,storageDir}=await setup(upstream,dir,undefined,15);
  for(let i=0;i<100;i++){try{if((await fs.stat(path.join(videoDir,id+'.mp4'))).size===24)break;}catch{}await new Promise(r=>setTimeout(r,10));}
  assert.deepEqual(await fs.readFile(path.join(videoDir,id+'.mp4')),MP4);
  const pending=await post(base);
  for(let i=0;i<100;i++){const t=JSON.parse(await fs.readFile(path.join(storageDir,pending.id+'.json'),'utf8'));if(t.videoStorage==='saved')break;await new Promise(r=>setTimeout(r,10));}
  assert.deepEqual(await fs.readFile(path.join(videoDir,pending.id+'.mp4')),MP4);assert.equal(upstream.generations().length,1);
});

test('concurrent save requests share one download and never expose a file before completion',async()=>{
  let release;let reads=0;const gate=new Promise(r=>release=r);
  const upstream=nativeMock({media:async()=>{reads++;await gate;return videoResponse();}});const{base}=await setup(upstream);const task=await post(base);
  let saving;for(let i=0;i<80;i++){saving=await(await realFetch(base+'/tasks/'+task.id)).json();if(saving.videoStorage==='saving')break;await new Promise(r=>setTimeout(r,5));}
  assert.equal(saving.videoStorage,'saving');assert.equal(saving.videoUrl,undefined);assert.equal((await realFetch(base+'/tasks/'+task.id+'/video')).status,404);
  await Promise.all([realFetch(base+'/tasks/'+task.id+'/save',{method:'POST'}),realFetch(base+'/tasks/'+task.id+'/save',{method:'POST'})]);
  release();const done=await terminal(base,task.id);assert.equal(done.videoStorage,'saved');assert.equal(reads,1);assert.equal(upstream.generations().length,1);
});
test('expired artifact links refresh only the existing task and media requests never receive the API key',async()=>{
  let polls=0;const upstream=nativeMock({poll:async()=>completed(++polls===1?'https://media.example.com/expired.mp4':'https://media.example.com/refreshed.mp4'),media:async url=>url.endsWith('/expired.mp4')?new Response('expired',{status:403}):videoResponse()});
  const{base}=await setup(upstream);const done=await terminal(base,(await post(base)).id);assert.equal(done.videoStorage,'saved');assert.equal(polls,2);assert.equal(upstream.generations().length,1);
  const mediaCalls=upstream.calls.filter(c=>c.url.startsWith('https://media.example.com/'));assert.equal(mediaCalls.length,2);assert.ok(mediaCalls.every(c=>!c.headers?.Authorization));
});
test('restart resumes an interrupted local save without submitting another video',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'minimax-save-resume-'));folders.push(dir);const id=crypto.randomUUID();
  await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify({id,status:'succeeded',videoStorage:'saving',upstreamVideoUrl:'https://media.example.com/resume.mp4',model:'MiniMax-H3',createdAt:Date.now()}));
  const upstream=nativeMock();const{base}=await setup(upstream,dir);const done=await terminal(base,id);assert.equal(done.videoStorage,'saved');assert.equal(upstream.generations().length,0);
});
