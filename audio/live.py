import subprocess,sys,time,os,glob
# Memory, CPU, delays with a real sound card, volume 0.  python3 live.py <track> <next track>   (Linux)
A=os.path.join(os.path.dirname(os.path.abspath(__file__)),"hearth-audio"); f,g=sys.argv[1:3]
p=subprocess.Popen([A],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,bufsize=1)
def do(*a): p.stdin.write("\t".join(map(str,a))+"\n"); p.stdin.flush()
def till(w):
    while True:
        l=p.stdout.readline().rstrip("\n").split("\t")
        if l[0]==w: return l
def kids(): return [int(x) for x in open(f"/proc/{p.pid}/task/{p.pid}/children").read().split()]
def pss(q): return sum(int(l.split()[1]) for l in open(f"/proc/{q}/smaps_rollup") if l.startswith("Pss:"))/1024
def cpu(): 
    s=0
    for q in [p.pid,*kids()]:
        v=open(f"/proc/{q}/stat").read().rsplit(")",1)[1].split(); s+=int(v[11])+int(v[12])
    return s/os.sysconf("SC_CLK_TCK")
print("device",till("device")[1]); do("volume",0); time.sleep(.5); print("idle %.1f MB"%pss(p.pid))
def ms(cmd,w):
    t=time.time(); do(*cmd); till(w); return (time.time()-t)*1000
print("start %.0f ms"%ms(("play","a",f,0,0,1,1),"playing")); time.sleep(3)
do("status"); a=float(till("pos")[2]); t=time.time(); time.sleep(5); do("status"); b=till("pos"); print("5 s of the clock = %.2f s of the track, gaps %s"%((float(b[2])-a)/(time.time()-t)*5,b[5]))
print("playing: helper %.1f MB + ffmpeg %s MB"%(pss(p.pid),["%.0f"%pss(q) for q in kids()]))
c=cpu(); time.sleep(8); print("cpu %.1f %% of a core"%((cpu()-c)/8*100))
do("viz",30); time.sleep(.3)
import threading
n=[0]; stop=[0]
def rd():
    while not stop[0]:
        if p.stdout.readline().startswith("viz"): n[0]+=1
th=threading.Thread(target=rd); th.start(); c=cpu(); time.sleep(6); print("with the picture 30/s: %.1f %%, %d frames in 6 s"%((cpu()-c)/6*100,n[0])); stop[0]=1; th.join(); do("viz",0); time.sleep(.2)
print("seek",["%.0f ms"%ms(("seek",x),"playing") for x in (100,20,60)])
do("next","b",g,0,1,1); time.sleep(1); print("next is ready: %.1f MB + %s"%(pss(p.pid),["%.0f"%pss(q) for q in kids()]))
print("⏭ to a ready one %.0f ms"%ms(("play","b",g,0,0,1,1),"playing"))
do("pause"); time.sleep(.5); c=cpu(); time.sleep(4); print("paused: cpu %.1f %%, %.1f MB"%((cpu()-c)/4*100,pss(p.pid)))
do("quit"); p.wait(5); print("left behind:",subprocess.run(["pgrep","-f","f32le"],capture_output=True,text=True).stdout.split())
