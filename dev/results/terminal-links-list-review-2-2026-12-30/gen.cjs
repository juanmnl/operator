let id=60;const R=[],T=[];const add=(t,u)=>{R.push(t);T.push(u)};const L='https://example.org/reports/2026/a/very/long/address/that/does/not/fit/on/one/row/of/the/terminal/because/it/goes/on/and/on/index.html?with=query&and=more&id='
for(let i=0;i<3;i++){id++;const b='http://localhost:'+(5000+id);add(`Both servers run now.\n\n- ${b}\n- ${b}/admin\n\nTell me if you want anything else.`,[b,b+'/admin'])}
for(let i=0;i<3;i++){id++;const b='https://api.y'+id+'.dev/v1';add(`Endpoints:\n\n1. ${b}\n2. ${b}/users\n\nDone.`,[b,b+'/users'])}
for(let i=0;i<3;i++){id++;const b='http://localhost:'+(5000+id);add(`- App: ${b}/\n- Admin: ${b}/admin\n\nDone.`,[b+'/',b+'/admin'])}
for(let i=0;i<2;i++){id++;const b='https://z'+id+'.dev/docs';add(`| Page | Address |\n|---|---|\n| Docs | ${b} |\n| Setup | ${b}/setup |\n\nDone.`,[b,b+'/setup'])}
for(let i=0;i<3;i++){id++;add(`The report is at ${L}${id} and you can open it now.`,[L+id])}
for(let i=0;i<3;i++){id++;add(`Open ${L}${id}`,[L+id])}
for(let i=0;i<3;i++){id++;const u=`https://github.com/acme/tool${id}/pull/77`;add(`Opened ${u}`,[u])}
require('fs').writeFileSync(__dirname+'/replies.json',JSON.stringify(R));require('fs').writeFileSync(__dirname+'/truth.json',JSON.stringify(T))
