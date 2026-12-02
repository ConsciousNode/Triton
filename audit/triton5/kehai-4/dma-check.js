// Kehai's audit: every bridge DMA access (reads too) must be inside the kernel's DMA window.
const path=require('path');const R='/home/claude/t5root';
const {runNetbsdProgram}=require(R+'/delivery-4/kernel/run-netbsd');
const BASE=5300*2187-1093, END=BASE+24*2187;
for (const [name,args,stdin] of [['echo',['hello','trit']],['cat',['/etc/x']],['ls',['/etc']],['sort',['/etc/x']]]) {
  const {InMemoryFS}=require(R+'/delivery-4/kernel/file-bridge');
  const fs=new InMemoryFS(); fs.mkdirp('/bin'); fs.mkdirp('/etc'); fs.addFile('/etc/x','b\na\nc\n');
  fs.addFile('/bin/'+name, require('fs').readFileSync(R+'/delivery-4/netbsd-bin/'+name),0o755);
  const t0=Date.now();
  const r=runNetbsdProgram({execPath:'/bin/'+name,argv:['/bin/'+name,...args],fs,maxSteps:300000000,recordDma:true});
  const log=r.dmaLog||[]; const out=log.filter(e=>e.addr<BASE||e.addr+e.len>END);
  console.log(name, JSON.stringify(r.stdoutText), 'exit',r.exitStatus,'steps',r.steps,'dma',log.length,'R',log.filter(e=>e.op==='R').length,'W',log.filter(e=>e.op==='W').length,'outside',out.length, out.slice(0,3), (Date.now()-t0)+'ms');
}
