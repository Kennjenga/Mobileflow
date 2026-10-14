const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const crypto=require('node:crypto'),os=require('node:os');
const authFile=process.env.MOBILEFLOW_SITE_AUTH_FILE||path.join(os.homedir(),'.config/mobileflow/site-auth.json');
let auth;
try {
  const stat=fs.statSync(authFile);
  if(!stat.isFile()||(stat.mode&0o077)!==0)throw Error('Authentication file must have permissions 600.');
  auth=JSON.parse(fs.readFileSync(authFile,'utf8'));
  if(!/^[a-f0-9]{32}$/.test(auth.salt)||!/^[a-f0-9]{64}$/.test(auth.hash))throw Error('Invalid authentication configuration.');
} catch(error) { throw Error(`Password protection is required: ${error.message} Configure ${authFile} before starting.`); }
const root=path.resolve(__dirname,'../website');
const port=Number(process.env.MOBILEFLOW_SITE_PORT||4173);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('MOBILEFLOW_SITE_PORT must be 1024–65535.');
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.md':'text/plain; charset=utf-8'};
const server=http.createServer((req,res)=>{
  const header=req.headers.authorization||'';
  let authorized=false;
  if(/^Basic [A-Za-z0-9+/]+={0,2}$/.test(header)&&header.length<=1024){
    const supplied=Buffer.from(header.slice(6),'base64');
    const hash=crypto.scryptSync(supplied,auth.salt,32);
    authorized=crypto.timingSafeEqual(hash,Buffer.from(auth.hash,'hex'));
  }
  if(!authorized){res.writeHead(401,{'WWW-Authenticate':'Basic realm="MobileFlow", charset="UTF-8"','Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8'});return res.end('Password required');}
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
server.listen(port,'127.0.0.1',()=>console.log(`MobileFlow website: http://127.0.0.1:${port}\nPassword protected; loopback only. Ctrl+C to stop.`));
