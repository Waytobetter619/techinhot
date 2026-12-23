// Worker-only operator task. stdout is an append-only, private checkpoint.
import {readFileSync} from "node:fs";
import {pendingPairs,checkGroup,evidence,recheck,grounded,type Checked} from "../../packages/backend/src/research/method-audit.ts";
import {sha256} from "../../packages/backend/src/lib/ids.ts";
import projects from "../../industry/evidence/research-projects.json" with {type:"json"};
import {sql,closeDb} from "../../packages/backend/src/db.ts";
const [,,mode,paperFile,checkpoint,expected]=process.argv;
if(!mode||!paperFile||!checkpoint||!["preview","classify","recheck","verify","apply"].includes(mode))throw Error("mode papers checkpoint [expected count]");
try {
  const papers:Record<string,string>=JSON.parse(readFileSync(paperFile,"utf8"));
  const github=mode==="apply"||mode==="verify"?JSON.parse(readFileSync(process.argv[6]!,"utf8")):{};
  const sources=projects.map(p=>{
    const abstract=papers[p.paper];
    if(!abstract||sha256(abstract)!==p.abstractHash)throw Error("Untrusted paper text");
    const readme=github[p.paper]?.text??"";
    if((mode==="apply"||mode==="verify")&&sha256(readme)!==p.readmeHash)throw Error("Untrusted readme");
    return {paper:p.paper,snapshot:p.snapshot,abstract,readme};
  });
  const rows=await pendingPairs();
  const byId=new Map(rows.map(r=>[r.id,r]));
  const done=new Map<string,Checked>();
  for(const line of readFileSync(checkpoint,"utf8").split("\n").filter(Boolean)){
    const v=evidence.parse(JSON.parse(line)),r=byId.get(v.id);
    if(r&&grounded(r,v,papers))done.set(v.id,v);
  }
  const open=rows.filter(r=>!done.has(r.id)&&r.original&&papers[r.paper]);
  console.error("AUDIT",rows.length,"verified",done.size,"eligible",open.length);
  if(mode==="recheck"){
    for(const row of done.values()){
      const checked=await recheck(row);
      if(checked!==row)console.log(JSON.stringify(checked));
    }
  }else if(mode==="apply"||mode==="verify"){
    if(done.size!==Number(expected))throw Error("Evidence missing or stale");
    const receipts=[...new Set([...done.values()].flatMap(v=>[v.receipt,...v.secondReceipt?[v.secondReceipt]:[]]))];
    const completed=await sql`SELECT id FROM receipts WHERE id=ANY(${receipts}::bigint[]) AND status='completed'
      AND purpose='research_assessment' AND (subject LIKE 'p4:%' OR subject LIKE 'p4-pair:%')`;
    if(completed.length!==receipts.length||[...done.values()].some(v=>["method","adjacent"].includes(v.relation)&&!v.secondReceipt))
      throw Error("Unverified assessment");
    console.error("completed receipts",completed.length);
    for(const label of ["method","adjacent","unrelated","insufficient"])
      console.error(label,[...done.values()].filter(r=>r.relation===label).length);
    if(mode==="apply")await sql.begin(async tx=>{
      await tx`INSERT INTO research_paper_texts(paper,snapshot,abstract,readme)
        SELECT paper,snapshot,abstract,readme FROM jsonb_to_recordset(${sql.json(sources)}::jsonb)
          s(paper text,snapshot text,abstract text,readme text)
        ON CONFLICT(paper) DO UPDATE SET abstract=excluded.abstract,readme=excluded.readme,snapshot=excluded.snapshot,imported_at=now()`;
      const changes=[...done.values()].map(v=>({id:v.id,version:v.version,value:v}));
      const saved=await tx`UPDATE method_links l SET quote=e.value->>'quote',reason=e.value->>'reason',relation=e.value->>'relation',
        verification=e.value,updated_at=now() FROM jsonb_to_recordset(${sql.json(changes)}::jsonb) e(id text,version timestamptz,value jsonb)
        WHERE l.fingerprint=e.id AND l.decision='pending' AND date_trunc('milliseconds',l.updated_at)=e.version RETURNING l.fingerprint`;
      if(saved.length!==changes.length)throw Error("Review conflict");
      console.error("committed",saved.length);
    });
  }else{
    const size=Number(expected||8);
    if(!Number.isInteger(size)||size<1||size>10)throw Error("Invalid batch size");
    const batches=[];
    for(const paper of new Set(open.map(r=>r.paper))){
      const group=open.filter(r=>r.paper===paper);
      for(let i=0;i<group.length;i+=size)batches.push(group.slice(i,i+size));
    }
    let failures=0,count=0;
    async function work(){
      while(batches.length&&failures<5){
        const batch=batches.shift()!;
        try{
          const output=await checkGroup(batch,papers[batch[0]!.paper]!);
          for(const v of output)console.log(JSON.stringify(v));
          count+=output.length;if(output.length)failures=0;else failures++;
          console.error("batch",batch.length,output.length,"total",count);
        }catch(e){console.error("failure",(e as Error).name,(e as Error).message.slice(0,110));failures++;}
        if(mode==="preview")break;
      }
    }
    await Promise.all(Array.from({length:mode==="preview"?1:2},work));
    if(failures)process.exitCode=1;
  }
}finally{await closeDb()}
