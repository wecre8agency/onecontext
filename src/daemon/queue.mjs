import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {getOneContextHome,withLock} from '../core/paths.mjs';
import {redactObject,redactText} from '../core/redactor.mjs';
import {processEvent} from '../core/compiler.mjs';

export function enqueueEvent(input) {
  if (!input || typeof input !== 'object' || typeof (input.type || input.eventType) !== 'string') throw new Error('Invalid event');
  const home=getOneContextHome();
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const clean=redactObject(input);
  const event={...clean.value,id:clean.value.id || randomUUID(),redactedCount:(Number(clean.value.redactedCount)||0)+clean.redactedCount};
  const line=JSON.stringify(event)+'\n';
  withLock(path.join(home,'.queue-lock'),()=>fs.appendFileSync(path.join(home,'queue.jsonl'),line,{mode:0o600}));
  return {queued:true,id:event.id};
}
export function drainQueue(db) {
  const home=getOneContextHome();
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const queue=path.join(home,'queue.jsonl'), batch=queue+'.processing', offset=batch+'.offset';
  return withLock(path.join(home,'.drain-lock'),()=>{
    let processed=0;
    for (;;) {
      const ready=withLock(path.join(home,'.queue-lock'),()=>{
        if (fs.existsSync(batch)) return true;
        if (!fs.statSync(queue,{throwIfNoEntry:false})?.size) return false;
        fs.renameSync(queue,batch);
        fs.writeFileSync(queue,'',{flag:'wx',mode:0o600});
        return true;
      });
      if (!ready) return {processed};
      const lines=fs.readFileSync(batch,'utf8').split('\n');
      const start=Number(fs.existsSync(offset) ? fs.readFileSync(offset,'utf8') : 0) || 0;
      for (let i=start;i<lines.length;i++) {
        if (!lines[i].trim()) continue;
        let event;
        try {event=JSON.parse(lines[i]);}
        catch {
          fs.appendFileSync(path.join(home,'queue-errors.log'),redactText('Invalid JSON at queue line '+(i+1)).text+'\n',{mode:0o600});
          continue;
        }
        processEvent(db,event);processed++;
        fs.writeFileSync(offset,String(i+1),{mode:0o600});
      }
      fs.rmSync(offset,{force:true});
      fs.unlinkSync(batch);
    }
  });
}
