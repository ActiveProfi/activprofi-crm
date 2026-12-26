const {randomUUID,randomInt} = require('node:crypto');
const {HttpError} = require('./errors.cjs');
const chat = require('./project-chat.cjs');
const {roomOptions,createRoom,meetingAccountEnabled} = require('./telemost.cjs');
const now = () => new Date().toISOString();
function check(ok,status=403) {
  if (!ok) throw new HttpError(status,status===403?'Встреча недоступна':'Проверьте параметры и состояние встречи');
}
function context(db,user,p) {
  const {state,actor,project}=chat.readState(db,user,p);
  const allowed = a => a && meetingAccountEnabled(db,a.id) && chat.discussionAccess(db,state,a,project);
  check(allowed(actor));
  return {actor,project,people:state.users.filter(allowed).map(({id,name})=>({id,name})),
    manage:actor.role==='admin'||[project.pmId,project.leaderId].includes(actor.id)};
}
function member(db,user,id) {
  const row=db.get('SELECT m.* FROM team_meetings m JOIN team_meeting_members t ON m.id=t.meeting WHERE m.id=? AND t.employee=?',id,user.id);
  check(row);
  return row;
}
function access(db,user,id,edit) {
  const row=member(db,user,id);
  const ctx=context(db,user,row.project);
  const canEdit=row.actor===user.id && ctx.manage;
  check(row.mode==='yes' && ['open','ended'].includes(row.status) && (!edit||canEdit));
  check(!db.get('SELECT 1 FROM telemost_sessions WHERE room=?',row.room));
  return {row,canEdit};
}
function acknowledge(db,employee,id,hide=false) {
  db.transaction(()=>{
    const at=now();
    db.run("UPDATE notifications SET read_at=? WHERE user_id=? AND kind='team-meeting' AND ref_id=? AND read_at=''",at,employee,id);
    if(hide) db.run("UPDATE team_meeting_members SET hidden_at=? WHERE meeting=? AND employee=? AND hidden_at=''",at,id,employee);
  });
}
async function handle(db,cfg,current,p,b) {
  const user=current(), me=user.id;
  const {manage,people}=context(db,user,p);
  const members=id=>db.all('SELECT employee FROM team_meeting_members WHERE meeting=?',id);
  const valid=ids=>ids.every(id=>people.some(a=>a.id===id));
  if (b.action==='invitation' || b.action==='hide') {
    check(typeof b.id==='string',400);
    const r=member(db,user,b.id);
    check(r.project===p && r.status==='open');
    acknowledge(db,me,r.id,b.action==='hide');
    if(b.action==='hide') return {hidden:true};
    const {id,actor,topic,mode,status,created}=r;
    return {manage,rows:[{id,actor,topic,mode,status,created,ready:r.materials!=='{}',members:members(id)}]};
  }
  if (b.action==='list') {
    const rows=db.all(`SELECT m.id,m.actor,topic,mode,status,created,materials!='{}' ready FROM team_meetings m
      JOIN team_meeting_members t ON m.id=t.meeting WHERE project=? AND t.employee=?
      ORDER BY (m.id=? AND m.status='open') DESC,created DESC,m.id DESC LIMIT 21 OFFSET ?`,
      p,me,typeof b.focus==='string'?b.focus:'',Number.isSafeInteger(b.offset)?Math.max(0,b.offset):0);
    return {manage,people:manage?people:[],demo:!!cfg.teamDemo,more:rows.length>20,
      rows:rows.slice(0,20).map(r=>({...r,members:members(r.id)}))};
  }
  let id=b.id;
  if (b.action==='create') {
    check(manage);
    check(typeof b.topic==='string' && b.topic.trim() && b.topic.length<=120 &&
      ['yes','no'].includes(b.mode) && Array.isArray(b.people) && b.people.length<=50 &&
      typeof b.operation==='string' && /^[a-f0-9-]{36}$/.test(b.operation),400);
    const ids=[...new Set([me,...b.people])];
    check(valid(ids));
    const prior=db.get('SELECT * FROM team_meetings WHERE actor=? AND operation=?',me,b.operation);
    if(prior) {
      check(prior.project===p && prior.topic===b.topic.trim() && prior.mode===b.mode &&
        JSON.stringify(members(prior.id).map(x=>x.employee).sort())===JSON.stringify(ids.sort()),409);
      return {id:prior.id};
    }
    if(!cfg.teamDemo) roomOptions(cfg,me,b.mode==='yes');
    id='team-'+randomUUID();
    db.transaction(()=>{
      db.run('INSERT INTO team_meetings(id,project,actor,operation,topic,mode,status,created) VALUES(?,?,?,?,?,?,?,?)',
        id,p,me,b.operation,b.topic.trim(),b.mode,'pending',now());
      for(const employee of ids)
        db.run('INSERT INTO team_meeting_members(meeting,employee) VALUES(?,?)',id,employee);
    });
  }
  check(typeof id==='string',400);
  const r=member(db,user,id);
  check(r.project===p);
  const owner=manage && r.actor===me;
  const set=status=>db.run('UPDATE team_meetings SET status=? WHERE id=?',status,id);
  if(b.action==='join') {
    check(r.status==='open' && r.link);
    if(r.mode==='yes') {
      // Only a client displaying the recording notice may request the link.
      check(b.notice==='recording-v1',409);
      db.run('UPDATE team_meeting_members SET informed_at=COALESCE(informed_at,?) WHERE meeting=? AND employee=?',now(),id,me);
    }
    if(!owner) acknowledge(db,me,id,true);
    return {url:cfg.teamDemo?'#team-chat/'+encodeURIComponent(p):r.link,demo:!!cfg.teamDemo};
  }
  if(b.action==='end') {
    check(owner && ['open','pending'].includes(r.status));
    set(r.status==='open'?'ended':'cancelled');
  } else {
    check(owner && ['create','start'].includes(b.action) && r.status==='pending');
    const all=members(id);
    check(valid(all.map(x=>x.employee)));
    if(!cfg.teamDemo) roomOptions(cfg,me,r.mode==='yes');
    set('creating');
    try {
      const link=cfg.teamDemo?'https://telemost.yandex.ru/j/'+randomInt(100000000,999999999):
        await createRoom(cfg,me,r.mode==='yes');
      const room=new URL(link).pathname.match(/^\/j\/(\d+)\/?$/)?.[1];
      const fresh=context(db,current(),p);
      check(room && fresh.actor.id===me && fresh.manage && all.every(x=>fresh.people.some(a=>a.id===x.employee)) &&
        !db.get('SELECT 1 FROM telemost_sessions WHERE room=?',room));
      const confirmed=now();
      const groups=cfg.teamDemo && r.mode==='yes'?require('./team-demo.cjs').groups(confirmed):{};
      db.transaction(()=>{
        check(db.run("UPDATE team_meetings SET status='open',link=?,room=?,confirmed=?,materials=? WHERE id=? AND status='creating'",
          link,room,confirmed,JSON.stringify(groups),id).changes);
        const recipients=all.filter(x=>x.employee!==me &&
          !db.get("SELECT 1 FROM notifications WHERE kind='team-meeting' AND ref_id=? AND user_id=?",id,x.employee));
        require('./notify.cjs').insert(db,recipients.map(({employee:userId})=>({
          userId,kind:'team-meeting',title:'Приглашение на видеовстречу',refKind:'team-meeting',refId:id
        })));
      });
    } catch(e) {
      db.run("UPDATE team_meetings SET status='unknown' WHERE id=? AND status='creating'",id);
      throw e;
    }
  }
  return {id};
}
// Single CRM process. After a crash the external POST may already have succeeded.
function recoverInterrupted(db) {
  return db.run("UPDATE team_meetings SET status='unknown' WHERE status='creating'").changes;
}
module.exports={access,handle,recoverInterrupted};
