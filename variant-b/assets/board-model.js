(function(root){
const display=typeof module!=='undefined'?require('./display-fields.js'):root.DisplayFields;
const lists=['notes','assets','objects'];
function anchor(item,side){const n=display.position(item),w=display.positive(item.w)||210,h=display.positive(item.h)||145;return {x:n.x+(side==='left'?0:side==='right'?w:w/2),y:n.y+(side==='top'?0:side==='bottom'?h:h/2)}}
function connection(b,l){const a=b.notes.find(n=>n.id===l.from),c=b.notes.find(n=>n.id===l.to);if(!a||(!c&&!l.end))return null;return {start:anchor(a,l.fromSide||'right'),end:c?anchor(c,l.toSide||'left'):l.end}}
function bounds(o){if(o.kind==='pen'){const xs=o.points.map(p=>p[0]),ys=o.points.map(p=>p[1]);return {x:o.x+Math.min(...xs),y:o.y+Math.min(...ys),w:Math.max(...xs)-Math.min(...xs),h:Math.max(...ys)-Math.min(...ys)}}if(['arrow','line'].includes(o.kind))return {x:Math.min(o.x,o.x+o.dx),y:Math.min(o.y,o.y+o.dy),w:Math.abs(o.dx),h:Math.abs(o.dy)};return {x:o.x,y:o.y,w:o.width||o.w||210,h:o.h||(o.image?(o.width||480)/o.ratio+60:145)}}
function items(b){return lists.flatMap(k=>(b[k]||[]).map(o=>({list:k,o})))}
function remove(b,ids){for(const k of lists)b[k]=(b[k]||[]).filter(o=>!ids.includes(o.id)||o.locked);const existing=new Set(items(b).map(x=>x.o.id));b.links=(b.links||[]).filter(l=>existing.has(l.from)&&(l.to?existing.has(l.to):!!l.end))}
function move(b,ids,dx,dy){for(const {o} of items(b))if(ids.includes(o.id)&&!o.locked){o.x=Math.max(0,(display.number(o.x)??0)+dx);o.y=Math.max(0,(display.number(o.y)??0)+dy)}}
function duplicate(b, ids, uid) {
  const map = new Map(), groups = new Map();
  // A copy is a new record. Keep the original, including any legacy fields, intact.
  const source = display.board(b);
  for (const {list, o} of items(source)) {
    if (!ids.includes(o.id)) continue;
    const copy = structuredClone(o);
    for (const key of ['w', 'h', 'color', 'fill', 'stroke', 'dx', 'dy']) {
      if (copy[key] === null) delete copy[key];
    }
    copy.id = uid();
    copy.x += 30;
    copy.y += 30;
    copy.locked = false;
    if (copy.group) {
      if (!groups.has(copy.group)) groups.set(copy.group, uid());
      copy.group = groups.get(copy.group);
    }
    if (copy.annotations) for (const n of copy.annotations) n.id = uid();
    if (list === 'assets') copy.fileId = o.fileId || o.id;
    (b[list] ??= []).push(copy);
    map.set(o.id, copy.id);
  }
  for (const link of source.links) {
    if (map.has(link.from) && map.has(link.to)) {
      b.links.push({...link, id: uid(), from: map.get(link.from), to: map.get(link.to)});
    }
  }
  return [...map.values()];
}
function history(){return {past:[],future:[],current:null}}
function record(h,b){const value=JSON.stringify(b);if(h.current===null){h.current=value;return}if(value===h.current)return;h.past.push(h.current);if(h.past.length>60)h.past.shift();h.current=value;h.future=[]}
// Only repair changed display scalars in the detached snapshot. Missing optional
// fields use the same DisplayFields defaults as invalid ones (including auto z).
// Never discard text, drawing points, links or malformed structures to force a save.
function restoreFields(item, saved, keys, parse, fallback) {
  for (const key of keys) {
    const value = item[key];
    if (value === saved?.[key] || value === undefined || parse(value) !== null) continue;
    if (value !== null && typeof value === 'object') continue;
    if (fallback === undefined) delete item[key];
    else item[key] = fallback;
  }
}
function restoreRows(target, current, restore) {
  const rows = display.rows(target);
  const previous = display.rows(current);
  // Without unique IDs we cannot distinguish a restored row from an untouched one.
  for (const group of [rows, previous]) {
    if (group.some(row => !row.id) || new Set(group.map(row => row.id)).size !== group.length) return;
  }
  const prior = new Map(previous.map(row => [row.id, row]));
  for (const row of rows) {
    restore(row, prior.get(row.id));
  }
}
function restoreBoard(target, current) {
  for (const list of lists) {
    restoreRows(target[list], current[list], (item, saved) => {
      restoreFields(item, saved, ['x','y'], display.number, 0);
      restoreFields(item, saved, ['z'], display.number);
      if (list === 'assets') {
        restoreFields(item, saved, ['width','ratio'], display.positive);
        restoreRows(item.annotations, saved?.annotations, (arrow, old) =>
          restoreFields(arrow, old, ['x1','y1','x2','y2'], display.number, 0));
        return;
      }
      restoreFields(item, saved, ['w','h'], display.positive);
      restoreFields(item, saved, ['fill'], display.paint);
      restoreFields(item, saved, ['color'], list === 'notes' ? display.noteColor : display.paint);
      if (list === 'objects') {
        restoreFields(item, saved, ['dx','dy'], display.number);
        restoreFields(item, saved, ['stroke'], display.positive);
      }
    });
  }
  restoreRows(target.links, current.links, (link, saved) => {
    if (link.end) restoreFields(link.end, saved?.end, ['x','y'], display.number, 0);
  });
}
function travel(h, back, currentBoard) {
  const from = back ? h.past : h.future;
  const to = back ? h.future : h.past;
  if (!from.length) return null;
  const target = JSON.parse(from.at(-1));
  const current = currentBoard ?? JSON.parse(h.current);
  restoreBoard(target, current);
  to.push(h.current);
  from.pop();
  // persist() records the board again. Match that snapshot to preserve the redo stack.
  h.current = JSON.stringify(target);
  return target;
}
const api={items,remove,move,duplicate,history,record,travel,bounds,anchor,connection};if(typeof module!=='undefined')module.exports=api;root.BoardModel=api;
})(globalThis);
