const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../website');
const port=Number(process.env.MOBILEFLOW_SITE_PORT||4173);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('MOBILEFLOW_SITE_PORT must be 1024–65535.');
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.md':'text/plain; charset=utf-8'};
const server=http.createServer((req,res)=>{
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});return res.end();}
  try{
    const url=new URL(req.url,'http://localhost');
    const decoded=decodeURIComponent(url.pathname);
    if(decoded.includes('\0')||decoded.includes('\\')){res.writeHead(400);return res.end();}
    const target=path.resolve(root,'.'+(decoded==='/'?'/index.html':decoded));
    const relative=path.relative(root,target);
    if(relative.startsWith('..')||path.isAbsolute(relative)||relative.split(path.sep).some(p=>p.startsWith('.'))){res.writeHead(403);return res.end();}
    const resolved=fs.realpathSync(target);
    const actual=path.relative(root,resolved);
    if(actual.startsWith('..')||path.isAbsolute(actual)||!fs.statSync(resolved).isFile()){res.writeHead(403);return res.end();}
    const type=mime[path.extname(resolved)];if(!type){res.writeHead(403);return res.end();}
    res.writeHead(200,{'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':'no-cache','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'"});
    if(req.method==='HEAD')return res.end();fs.createReadStream(resolved).pipe(res);
  }catch{res.writeHead(404);res.end('Not found');}
});
server.on('error',error=>{console.error(error.message);process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>console.log(`MobileFlow website: http://127.0.0.1:${port}\nLoopback only. Ctrl+C to stop.`));
