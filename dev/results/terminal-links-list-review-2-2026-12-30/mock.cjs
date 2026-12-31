// local mock of /v1/messages: streams reply N in small deltas
const http=require('http'),fs=require('fs');const replies=JSON.parse(fs.readFileSync(__dirname+'/replies.json'));
const DELAY=+process.env.DELAY||30, SIZE=+process.env.SIZE||4
http.createServer((q,r)=>{let b='';q.on('data',d=>b+=d);q.on('end',async()=>{fs.appendFileSync(__dirname+'/req.log',q.method+' '+q.url+' '+b.length+'\n')
 if(!q.url.startsWith('/v1/messages')||q.url.includes('count_tokens')){r.setHeader('content-type','application/json');r.end(JSON.stringify({input_tokens:10}));return}
 let j={};try{j=JSON.parse(b)}catch{};const us=(j.messages||[]).filter(m=>m.role==='user');const last=JSON.stringify(us.at(-1)||'');const m=/PROBE (\d+)/.exec(last);const text=m&&j.stream?replies[+m[1]]:'ok'
 const msg={id:'msg_'+Date.now(),type:'message',role:'assistant',model:j.model||'x',content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:10,output_tokens:1}}
 if(!j.stream){r.setHeader('content-type','application/json');r.end(JSON.stringify({...msg,content:[{type:'text',text}],stop_reason:'end_turn'}));return}
 r.writeHead(200,{'content-type':'text/event-stream'});const ev=(t,d)=>r.write(`event: ${t}\ndata: ${JSON.stringify({type:t,...d})}\n\n`)
 ev('message_start',{message:msg});ev('content_block_start',{index:0,content_block:{type:'text',text:''}})
 for(let i=0;i<text.length;i+=SIZE){ev('content_block_delta',{index:0,delta:{type:'text_delta',text:text.slice(i,i+SIZE)}});await new Promise(s=>setTimeout(s,DELAY))}
 ev('content_block_stop',{index:0});ev('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:50}});ev('message_stop',{});r.end()})}).listen(18733,'127.0.0.1')
