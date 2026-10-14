const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const candidates=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
const problems=[];let checked=0;
const forbidden=/^(?:artifacts\/|\.test-|node_modules\/|out\/|test\/hardware\/)|\.vsix$|(?:^|\/)\.env(?:\.|$)|\.(?:pem|key|p12|pfx|keystore|jks)$/i;
const privateDocs=/^docs\/(?:.*handoff\.txt|next-session-prompt\.txt|(?:hardware-testing|workflow-verification|release-validation|builder-verification|ios-foundations|ios-runtime-verification|ios-workflow-verification|ios-preview-package-verification)\.html)$/;
const sensitive=[/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,/gh[pousr]_[A-Za-z0-9]{30,}/,/github_pat_[A-Za-z0-9_]{40,}/,/AKIA[A-Z0-9]{16}/,/\b\d{7}[A-Z]{2}\d{6}\b/,/\b\d{8}-?[0-9A-F]{16}\b/,/C:(?:\\+|\/)Users(?:\\+|\/)user(?:\\+|\/)/i];
for(const file of candidates){const normalized=file.replace(/\\/g,'/');if(forbidden.test(normalized)||privateDocs.test(normalized))problems.push(`Private/generated file included: ${normalized}`);const absolute=path.join(root,file);if(!fs.existsSync(absolute))continue;const stat=fs.lstatSync(absolute);if(stat.isSymbolicLink()){problems.push(`Review symbolic link: ${normalized}`);continue;}if(!stat.isFile())continue;if(stat.size>5*1024*1024){problems.push(`Unexpected large file: ${normalized}`);continue;}if(/\.(?:png|jpe?g|gif|ico|woff2?)$/i.test(file))continue;let text=fs.readFileSync(absolute,'utf8');
 // Only this reviewed synthetic fixture is permitted, only in its two tests.
 if(['test/iosDiscovery.test.ts','test/iosFoundationHost.ts'].includes(normalized))text=text.split(['00008110','001234567890ABCD'].join('-')).join('SYNTHETIC_DEVICE_FIXTURE');
 if(sensitive.some(pattern=>pattern.test(text)))problems.push(`Potential credential or physical identity: ${normalized}`);checked++;}
if(problems.length){console.error(problems.join('\n'));process.exitCode=1;}else console.log(`GitHub candidate scan PASS: ${checked} text files checked. Targeted scan only; review staged content before committing.`);
