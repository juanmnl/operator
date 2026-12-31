import pty,os,sys,time,select,json,fcntl,termios,struct,signal,subprocess
D=os.path.dirname(os.path.abspath(__file__)); cols=int(sys.argv[1]); n=int(sys.argv[2]); out=sys.argv[3]
key='sk-ant-api03-'+'x'*60+'DUMMYDUMMYDUMMYDUMMY'
proj=D+'/proj'
json.dump({'hasCompletedOnboarding':True,'theme':'dark','customApiKeyResponses':{'approved':[key[-20:]],'rejected':[]},'projects':{os.path.realpath(proj):{'hasTrustDialogAccepted':True,'hasCompletedProjectOnboarding':True}}},open(D+'/cfg/.claude.json','w'))
json.dump({'tui':'default'},open(D+'/set.json','w'))
env={k:v for k,v in os.environ.items() if not k.startswith(('CLAUDE','ANTHROPIC','OPERATOR'))}
env.update(CLAUDE_CONFIG_DIR=D+'/cfg',ANTHROPIC_API_KEY=key,ANTHROPIC_BASE_URL='http://127.0.0.1:18733',DISABLE_AUTOUPDATER='1',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1',TERM='xterm-256color',COLORTERM='truecolor',FORCE_HYPERLINK=os.environ.get('HL','1'))
pid,fd=pty.fork()
if pid==0:
    os.chdir(proj); os.execvpe('claude',['claude','--settings',D+'/set.json'],env)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',30,cols,0,0))
raw=b''; ev=[]; T0=time.time()
def pump(s,quiet=None):
    global raw
    end=time.time()+s; last=time.time()
    while time.time()<end:
        r,_,_=select.select([fd],[],[],.05)
        if r:
            try: d=os.read(fd,65536)
            except OSError: return
            ev.append([len(raw),int((time.time()-T0)*1000)]); raw+=d; last=time.time()
        elif quiet and time.time()-last>quiet: return
pump(6); first=raw.decode('utf8','replace')
open(out+'.first','w').write(first)
if n==0: os.kill(pid,signal.SIGKILL); print(first[-2500:]); sys.exit()
for i in range(n):
    os.write(fd,('PROBE %d'%i).encode()); pump(.6)
    ev.append([len(raw),int((time.time()-T0)*1000),'turn',i])
    os.write(fd,b'\r'); pump(40,2.5)
open(out+'.bin','wb').write(raw); json.dump(ev,open(out+'.json','w'))
os.kill(pid,signal.SIGKILL); os.waitpid(pid,0); print(out,len(raw))
