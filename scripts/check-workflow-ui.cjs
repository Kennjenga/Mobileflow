#!/usr/bin/env node
// Device-free browser check of the compiled webview. Requires local Chrome; installs nothing.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const browser = process.env.MOBILEFLOW_REVIEW_BROWSER || 'google-chrome';
const directory = fs.mkdtempSync(path.join(root, 'artifacts', 'workflow-ui-review-'));
const fixture = String.raw`
const checks = [];
const assert = (condition, name) => { if (!condition) throw Error(name); checks.push(name); };
let current = {draft:{version:1,id:'review',name:'Debug snapshot',steps:[]},dirty:false,busy:false,saved:[],issues:[]};
const messages = [];
const receive = event => window.dispatchEvent(new MessageEvent('message',{data:event}));
window.acquireVsCodeApi = () => ({setState(){}, postMessage(message){
  messages.push(message);
  if(message.type === 'edit') { current = {...current,draft:structuredClone(message.draft),dirty:true}; queueMicrotask(()=>receive({type:'state',requestId:message.requestId,state:current})); }
}});
try {
  await import('/out/webview/webview/editor.js');
  const el = id => document.getElementById(id);
  const state = () => receive({type:'state',requestId:messages.at(-1).requestId,state:structuredClone(current)});
  assert(el('cancel').disabled, 'Cancel disabled while loading');
  state();
  assert(!el('empty').hidden && el('starters').children.length === 3, 'Empty sequence offers Android starter templates');
  el('starters').firstElementChild.click();
  assert(messages.at(-1).type === 'new' && messages.at(-1).templateId === 'install-launch', 'Starter uses existing template protocol');
  state();
  document.querySelector('[aria-label="Add Launch app"]').click(); await Promise.resolve();
  const input = document.querySelector('#parameters input'); input.focus(); input.value = 'com.example.review'; input.dispatchEvent(new Event('input')); await Promise.resolve();
  assert(document.activeElement === input && document.querySelector('.step-caption small').textContent === 'com.example.review', 'Parameter edits retain focus and update step summary');
  document.querySelector('[aria-label="Add Screenshot"]').click(); await Promise.resolve();
  assert(el('steps').children.length === 2 && el('settings-title').textContent.includes('Screenshot'), 'Adding an action selects its settings');
  document.querySelector('[aria-label="Move step 2 up"]').click(); await Promise.resolve();
  assert(current.draft.steps[0].type === 'screenshot', 'Reordering preserves action identity');
  current.issues = [{field:'steps.1.packageId',message:'Review the package'}]; state();
  assert(el('run').disabled && !el('validation').hidden, 'Validation blocks execution and describes the step');
  current.issues = []; state();
  el('run').click(); assert(messages.at(-1).type === 'run', 'Review and run uses existing confirmation protocol');
  receive({type:'execution',state:'preparing'});
  assert(el('name').disabled && !el('cancel').disabled && [...document.querySelectorAll('#catalog button')].every(b=>b.disabled), 'Run preparation locks editing and enables cancellation');
  el('cancel').click(); assert(messages.at(-1).type === 'cancel','Cancellation uses existing host protocol');
  receive({type:'execution',state:'finished',result:{state:'cancelled',serial:'fixture-only',steps:[]}});
  assert(el('run-state').textContent === 'cancelled' && el('cancel').disabled,'Finished run restores controls and shows outcome');
  current = {...current,draft:{version:2,platform:'ios',id:'ios-review',name:'iOS identity plan',steps:[{type:'deviceIdentity'}]},executionUnavailable:'iOS workflow execution is unavailable.'}; state();
  assert(el('run').disabled && el('catalog').children.length === 1 && el('platform-note').textContent.includes('unavailable'), 'iOS remains planning only');
  assert(!messages.some(m=>['pair','authorize','install','launch'].includes(m.type)), 'Review sent no device or trust operations');
  current = {...current,draft:{version:1,id:'review',name:'Debug snapshot',steps:[{type:'metadata'},{type:'screenshot'},{type:'logs',lines:200}]},executionUnavailable:undefined}; state();
  document.activeElement.blur(); window.scrollTo(0,0);
  await new Promise(requestAnimationFrame);
  assert(document.documentElement.scrollWidth <= innerWidth, 'Layout fits viewport without horizontal scrolling');
  const report = document.createElement('pre'); report.id='review-result'; report.hidden=true; report.textContent=JSON.stringify({status:'PASS',width:innerWidth,checks}); document.body.append(report);
} catch(error) { const report=document.createElement('pre');report.id='review-result';report.textContent=JSON.stringify({status:'FAIL',reason:error.message,checks});document.body.append(report); }
`;
const theme = `:root{--vscode-font-family:system-ui;--vscode-font-size:13px;--vscode-foreground:#d4d9e2;--vscode-descriptionForeground:#a0acbb;--vscode-editor-background:#161b23;--vscode-sideBar-background:#1c232e;--vscode-widget-border:#364151;--vscode-input-background:#141a23;--vscode-input-foreground:#edf2fa;--vscode-button-background:#3d71dc;--vscode-button-foreground:white;--vscode-button-secondaryBackground:#303b4d;--vscode-button-secondaryForeground:#e0e7f1;--vscode-button-secondaryHoverBackground:#3b4a60;--vscode-focusBorder:#6b99ff;--vscode-errorForeground:#ff9a9a;}`;
const server = http.createServer((req,res)=>{
  if(req.url === '/') {res.setHeader('Content-Type','text/html');return res.end(`<html><head><meta charset="UTF-8"><link rel="stylesheet" href="/media/workflow-editor.css"><style>${theme}</style></head><body><main id="app"></main><script type="module">${fixture}</script></body></html>`);}
  if(!['/media/workflow-editor.css','/out/webview/webview/editor.js','/out/webview/editor/state.js'].includes(req.url)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',req.url.endsWith('.css')?'text/css':'text/javascript');res.end(fs.readFileSync(path.join(root,req.url)));
});
server.listen(0,'127.0.0.1',async()=>{
  try {
    const reports=[];
    for(const width of [1440,480]) {
      const args=['--headless','--no-sandbox','--disable-gpu','--no-first-run','--no-default-browser-check',`--user-data-dir=${path.join(directory,`chrome-${width}`)}`,`--window-size=${width},1200`,'--hide-scrollbars','--virtual-time-budget=5000','--dump-dom',`--screenshot=${path.join(directory,`workflow-${width}.png`)}`,`http://127.0.0.1:${server.address().port}/`];
      const output=await new Promise((resolve,reject)=>{const child=spawn(browser,args);let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);const timeout=setTimeout(()=>child.kill(),30000);child.on('error',error=>{clearTimeout(timeout);reject(error);});child.on('close',code=>{clearTimeout(timeout);code===0?resolve(stdout):reject(Error(stderr));});});
      const match=output.match(/<pre id="review-result"[^>]*>(.*?)<\/pre>/s);if(!match)throw Error('Browser did not return a UI report');
      const report=JSON.parse(match[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>')); reports.push(report);
      if(report.status !== 'PASS')throw Error(JSON.stringify(report));
    }
    fs.writeFileSync(path.join(directory,'results.json'),JSON.stringify({status:'PASS',scope:'Device-free compiled browser UI; mocked host protocol',reports},null,2));console.log(JSON.stringify({status:'PASS',directory,reports},null,2));
  } catch(error) {console.error(error);process.exitCode=1;} finally {server.close();}
});
