const R='/home/claude/t5r41';
const {runNetbsdProgram}=require(R+'/delivery-4/kernel/run-netbsd');
const {InMemoryFS}=require(R+'/delivery-4/kernel/file-bridge');
const fsn=require('fs');
for (const [name,args] of [['expr',['17','%','5']],['expr',['length','ternary']],['tr',['-d','aeiou']],['ls',['-l','/w']],['test',['-d','/w']]]) {
  const fs=new InMemoryFS(); fs.mkdirp('/bin'); fs.mkdirp('/w'); fs.addFile('/w/trit.txt','-1 0 +1\n');
  fs.addFile('/bin/'+name, fsn.readFileSync(R+'/delivery-4/netbsd-bin/'+name),0o755);
  const r=runNetbsdProgram({execPath:'/bin/'+name,argv:['/bin/'+name,...args],fs,stdin:'balanced ternary\n',maxSteps:400000000});
  console.log(name,args.join(' '),'=>',JSON.stringify(r.stdoutText),JSON.stringify(r.stderrText),'exit',r.exitStatus);
}
