const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),site=path.join(root,'website');
const context={window:{}};vm.runInNewContext(fs.readFileSync(path.join(site,'content.js'),'utf8'),context);
const snapshotName='progress-20261020-kennbuilds-0.5.1-review.json';
assert.ok(fs.readFileSync(path.join(site,'app.js'),'utf8').includes(`fetch('${snapshotName}'`),'Website must load the checked progress snapshot');
const content=context.window.MOBILEFLOW_CONTENT, snapshot=JSON.parse(fs.readFileSync(path.join(site,snapshotName),'utf8'));
assert.equal(snapshot.schemaVersion,1);assert.equal(snapshot.version,JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version);
const articleIds=new Set();for(const article of content.articles){assert.ok(!articleIds.has(article.id));articleIds.add(article.id);assert.ok(article.title&&article.body&&article.description);for(const match of article.body.matchAll(/href="#docs\/([^"#]+)"/g))assert.ok(content.articles.some(a=>a.id===match[1]),`Missing article ${match[1]}`);for(const match of article.body.matchAll(/<pre><code>([\s\S]*?)<\/code><\/pre>/g)){if(match[1].trim().startsWith('{'))JSON.parse(match[1]);}}
const statuses=new Set(['PASS','PENDING','BLOCKED','FAIL']);const gates=new Set();for(const gate of snapshot.gates){assert.ok(!gates.has(gate.id));gates.add(gate.id);assert.ok(statuses.has(gate.status));assert.ok(['Android','iOS','Shared'].includes(gate.platform));assert.ok(gate.title&&gate.detail&&gate.evidence);assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(gate.date));}
const html=fs.readFileSync(path.join(site,'index.html'),'utf8');for(const m of html.matchAll(/(?:src|href)="([^"#]+)"/g)){if(!/^[a-z]+:/i.test(m[1]))assert.ok(fs.existsSync(path.join(site,m[1])),`Missing asset ${m[1]}`);}
assert.ok(html.includes('Content-Security-Policy'));assert.ok(!/<script(?![^>]*src=)[^>]*>[^<]/.test(html));
for(const name of ['app.js','content.js','planning.js'])new vm.Script(fs.readFileSync(path.join(site,name),'utf8'),{filename:name});
const planning=require(path.join(site,'planning.js'));const note={id:'note-1',title:'Review recovery',stage:'planned',createdAt:'2026-10-14T00:00:00.000Z'};
assert.deepEqual(planning.validate({version:1,notes:[note]}).notes,[note]);assert.equal(planning.merge({version:1,notes:[note]},{version:1,notes:[note]}).notes.length,1);
assert.throws(()=>planning.validate({version:1,notes:[{...note,stage:'PASS'}]}));assert.throws(()=>planning.validate({version:1,notes:[note,note]}));assert.throws(()=>planning.validate({version:1,notes:[{...note,command:'shell'}]}));assert.throws(()=>planning.merge({version:1,notes:[note]},{version:1,notes:[{...note,title:'Conflict'}]}));assert.throws(()=>planning.validate({version:1,notes:Array.from({length:101},(_,i)=>({...note,id:'n'+i}))}));
const hostile={...note,title:'<img src=x onerror=alert(1)>'};assert.equal(planning.validate({version:1,notes:[hostile]}).notes[0].title,hostile.title);
console.log(`Website checks PASS: ${articleIds.size} articles, ${gates.size} dated gates, local assets, valid JSON examples, syntax and planning validation/merge protections.`);
