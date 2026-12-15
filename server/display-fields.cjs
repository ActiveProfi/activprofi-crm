const fields = require('../variant-b/assets/display-fields.js');
const {HttpError} = require('./errors.cjs');
const {isDeepStrictEqual} = require('node:util');

function invalid(key) {
  throw new HttpError(400, 'Некорректное поле: ' + key);
}

function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

// Compare individual fields by stable ID so editing one item does not require
// repairing unrelated historical data. Only local records supply previous values.
function checkList(key, list, previous, check) {
  if (list === undefined || isDeepStrictEqual(list, previous)) return;
  if (!Array.isArray(list)) invalid(key);
  const prior = new Map(fields.rows(previous).filter(row => row.id).map(row => [row.id, row]));
  for (const item of list) {
    if (!record(item)) invalid(key);
    const before = prior.get(item.id);
    prior.delete(item.id);
    if (isDeepStrictEqual(item, before)) continue;
    check(item, before);
  }
}

function checkValues(item, before, keys, parse) {
  for (const key of keys) {
    const value = item[key];
    if (value !== undefined && value !== before?.[key] && parse(value) === null) invalid(key);
  }
}

function checkBoard(board, previous) {
  if (!record(board)) invalid('board');
  for (const list of ['notes', 'assets', 'objects']) {
    checkList(list, board[list], previous?.[list], (item, before) => {
      checkValues(item, before, ['x', 'y', 'z'], fields.number);
      if (list === 'assets') {
        checkValues(item, before, ['width', 'ratio'], fields.positive);
        checkList('annotations', item.annotations, before?.annotations, (arrow, old) => {
          checkValues(arrow, old, ['x1', 'y1', 'x2', 'y2'], fields.number);
        });
        return;
      }
      checkValues(item, before, ['w', 'h'], fields.positive);
      checkValues(item, before, ['fill'], fields.paint);
      checkValues(item, before, ['color'], list === 'notes' ? fields.noteColor : fields.paint);
      if (item.text !== undefined && item.text !== before?.text && typeof item.text !== 'string') invalid('text');
      if (list === 'objects') {
        checkValues(item, before, ['dx', 'dy'], fields.number);
        checkValues(item, before, ['stroke'], fields.positive);
        if (item.points !== undefined || item.kind === 'pen') {
          const unchanged = before && item.kind === before.kind && isDeepStrictEqual(item.points, before.points);
          if (!unchanged && (!Array.isArray(item.points) || !item.points.every(fields.point))) invalid('points');
        }
      }
    });
  }
  checkList('links', board.links, previous?.links, (link, before) => {
    if (link.end == null) return;
    if (!record(link.end)) invalid('end');
    checkValues(link.end, before?.end, ['x', 'y'], fields.number);
  });
}

function project(item, before) {
  if (item.mockup !== undefined && !isDeepStrictEqual(item.mockup, before?.mockup)) {
    if (!record(item.mockup)) invalid('mockup');
    const data = item.mockup.data;
    if (data !== undefined && data !== '' && data !== before?.mockup?.data && !fields.image(data)) invalid('mockup.data');
  }
  if (item.board !== undefined && !isDeepStrictEqual(item.board, before?.board)) checkBoard(item.board, before?.board);
}

function client(item, before) {
  for (const key of ['decks', 'proposals']) {
    checkList(key, item[key], before?.[key], (doc, old) => {
      if ((!old || doc.version !== old.version) && fields.version(doc.version) === null) invalid('version');
    });
  }
}

function nextVersion(documents) {
  const last = fields.rows(documents).reduce((max, doc) => Math.max(max, fields.version(doc.version) ?? 0), 0);
  if (!Number.isSafeInteger(last + 1)) invalid('version');
  return last + 1;
}

module.exports = {project, client, nextVersion};
