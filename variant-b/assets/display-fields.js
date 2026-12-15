// Shared by the browser and the server. Display defaults never modify the saved object.
(function(root) {
  function number(value) {
    if (typeof value === 'string' && value.trim()) value = Number(value);
    return Number.isFinite(value) ? value : null;
  }

  function positive(value) {
    const n = number(value);
    return n > 0 ? n : null;
  }

  function version(value) {
    const n = positive(value);
    return Number.isSafeInteger(n) ? n : null;
  }

  function paint(value) {
    // Expand legacy CSS shorthand for rendering without rewriting the saved board.
    if (typeof value === 'string' && /^#[a-f\d]{3}$/i.test(value)) {
      return '#' + value.slice(1).replace(/./g, '$&$&');
    }
    return typeof value === 'string' && /^(?:#[a-f\d]{6}|none)$/i.test(value) ? value : null;
  }

  function noteColor(value) {
    return ['yellow', 'blue', 'pink', 'green'].includes(value) ? value : null;
  }

  function image(value) {
    if (typeof value !== 'string') return '';
    const prefix = /^data:(image\/(?:png|jpeg|webp)|application\/octet-stream);base64,/i.exec(value);
    if (!prefix) return '';
    const data = value.slice(prefix[0].length);
    if (data.length < 16 || data.length % 4 || !/^[a-z\d+/]+={0,2}$/i.test(data)) return '';
    const header = atob(data.slice(0, 16));
    let type;
    if (header.startsWith('\x89PNG\r\n\x1a\n')) type = 'image/png';
    else if (header.startsWith('\xff\xd8\xff')) type = 'image/jpeg';
    else if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') type = 'image/webp';
    if (!type || ![type, 'application/octet-stream'].includes(prefix[1].toLowerCase())) return '';
    return 'data:' + type + ';base64,' + data;
  }

  function rows(value) {
    return Array.isArray(value) ? value.filter(row => row && typeof row === 'object' && !Array.isArray(row)) : [];
  }

  function point(pair) {
    return Array.isArray(pair) && number(pair[0]) !== null && number(pair[1]) !== null;
  }

  function position(item) {
    return {x: number(item.x) ?? 0, y: number(item.y) ?? 0};
  }

  function drawing(item) {
    const points = Array.isArray(item.points) ? item.points.filter(point).map(([x,y]) => [number(x), number(y)]) : [];
    return {...item, ...position(item), w: positive(item.w), h: positive(item.h),
      dx: number(item.dx), dy: number(item.dy), stroke: positive(item.stroke),
      color: paint(item.color), fill: paint(item.fill), text: typeof item.text === 'string' ? item.text : '', points};
  }

  function annotation(item) {
    return {...item, x1: number(item.x1) ?? 0, y1: number(item.y1) ?? 0,
      x2: number(item.x2) ?? 0, y2: number(item.y2) ?? 0};
  }

  function asset(item) {
    return {...item, ...position(item), width: positive(item.width) ?? 480, ratio: positive(item.ratio) ?? 1,
      z: number(item.z), annotations: rows(item.annotations).map(annotation)};
  }

  function board(data) {
    const notes = rows(data?.notes).map(n => ({...n, ...position(n), w: positive(n.w), h: positive(n.h),
      z: number(n.z), color: noteColor(n.color) ?? 'yellow', fill: paint(n.fill), text: typeof n.text === 'string' ? n.text : ''}));
    const assets = rows(data?.assets).map(asset);
    const objects = rows(data?.objects).map(o => ({...drawing(o), z: number(o.z)}));
    const links = rows(data?.links).map(l => ({...l, end: l.end && position(l.end)}));
    let layer = 1;
    for (const item of [...notes, ...assets, ...objects]) item.z ??= layer++;
    return {notes, assets, objects, links};
  }

  const api = {number, positive, version, paint, noteColor, image, rows, point, position, drawing, annotation, asset, board};
  if (typeof module !== 'undefined') module.exports = api;
  else root.DisplayFields = api;
})(globalThis);
