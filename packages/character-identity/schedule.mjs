import {createHash} from 'node:crypto';
// A reminder this late was missed: the computer was off or another character ran.
export const LATE_MS=2*60_000;
const when=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
// Parse only the installed official Schedule framing, after host source validation.
export function scheduledEvents(message,now=Date.now()){
 if(message?.source?.kind!=='schedule')return [];
 const text=message.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n')??'';
 const field=name=>text.split('\n').find(l=>l.startsWith(name+': '))?.slice(name.length+2);
 // DSH 0.2.2 injects a management notice with the same source kind when a task
 // involving this Session changes elsewhere. It is not a due reminder: never
 // forward it to QQ, never treat it as a receipt.
 if(text.startsWith('[SCHEDULE CHANGE]\n'))return [];
 let rows;if(text.startsWith('[SCHEDULE REMINDER BATCH]\n'))rows=JSON.parse(field('reminders_json'));
 else if(text.startsWith('[SCHEDULE REMINDER]\n'))rows=[{schedule_id:JSON.parse(field('schedule_id_json')),occurrence_at:field('occurrence_at'),reminder_prompt:JSON.parse(field('reminder_prompt_json'))}];else throw Error('Unknown official schedule framing');
 if(!Array.isArray(rows)||rows.length>100)throw Error('Invalid schedule batch');
 return rows.map(r=>{if(typeof r.schedule_id!=='string'||typeof r.reminder_prompt!=='string'||!Number.isFinite(Date.parse(r.occurrence_at)))throw Error('Invalid schedule receipt');const due=Date.parse(r.occurrence_at),missed=now-due>=LATE_MS;return {eventId:'schedule:'+createHash('sha256').update(r.schedule_id+'\n'+r.occurrence_at).digest('hex'),kind:'scheduled_reminder',text:((missed?`[提醒已错过，原定 ${when(due)}]`:'[提醒到期]')+'\n'+r.reminder_prompt).slice(0,3000),...(missed?{missedDueAt:new Date(due).toISOString()}:{})};});
}
