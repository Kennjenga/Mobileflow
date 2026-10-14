(function (root) {
  'use strict';
  const stages = ['planned', 'working', 'done'];
  function validate(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 || Object.keys(value).some(k => !['version', 'notes'].includes(k)) || !Array.isArray(value.notes) || value.notes.length > 100) throw new Error('Use a version 1 MobileFlow planning export with at most 100 notes.');
    const seen = new Set();
    const notes = value.notes.map(note => {
      if (!note || typeof note !== 'object' || Array.isArray(note) || Object.keys(note).some(k => !['id', 'title', 'stage', 'createdAt'].includes(k))) throw new Error('Unexpected planning-note fields.');
      if (typeof note.id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(note.id) || seen.has(note.id)) throw new Error('Each planning note needs a unique valid ID.');
      if (typeof note.title !== 'string' || !note.title.trim() || note.title.length > 240 || /[\x00-\x1f]/.test(note.title)) throw new Error('Notes need 1–240 printable characters.');
      if (!stages.includes(note.stage)) throw new Error('Note stage must be planned, working or done.');
      if (typeof note.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(note.createdAt) || note.createdAt.length > 40 || !Number.isFinite(Date.parse(note.createdAt))) throw new Error('Invalid planning-note date.');
      seen.add(note.id);
      return {id: note.id, title: note.title.trim(), stage: note.stage, createdAt: note.createdAt};
    });
    return {version: 1, notes};
  }
  function merge(current, incoming) {
    const a = validate(current), b = validate(incoming), map = new Map(a.notes.map(n => [n.id, n]));
    for (const note of b.notes) {
      if (map.has(note.id) && JSON.stringify(map.get(note.id)) !== JSON.stringify(note)) throw new Error('A note ID conflicts with existing content. Existing notes were preserved.');
      map.set(note.id, note);
    }
    return validate({version: 1, notes: [...map.values()]});
  }
  const api = {validate, merge, stages};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MobileFlowPlanning = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
