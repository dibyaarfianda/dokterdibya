/* Reads the POP-Q part of the gynecology exam: { enabled, uterus, values: { Aa, Ba, ... } }.
 * Used by the exam form, the resume text and the PDF report, so all three agree on what counts as filled in. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./popq-logic.js'));
  else root.PopqExam = factory(root.POPQ);
})(typeof self !== 'undefined' ? self : this, function (POPQ) {
  'use strict';
  const { POINTS, ORDER } = POPQ;

  /** state: 'off' | 'incomplete' | 'ready'. An out-of-range value counts as missing, never as zero. */
  function read(popq) {
    if (!popq || popq.enabled !== true) return { state: 'off', missing: [], v: null };
    const values = popq.values || {}, v = { uterus: popq.uterus }, missing = [];
    if (typeof popq.uterus !== 'boolean') missing.push('uterus');
    ORDER.forEach(k => {
      if (k === 'D' && popq.uterus === false) { v.D = null; return; }
      const n = values[k], p = POINTS[k];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < p.min || n > p.max || !Number.isInteger(n * 2)) missing.push(k);
      else v[k] = n;
    });
    return missing.length ? { state: 'incomplete', missing, v: null } : { state: 'ready', missing, v };
  }

  /** Free note of the doctor, printed on the report and in the resume. */
  function note(popq) {
    const text = popq && typeof popq.note === 'string' ? popq.note : '';
    return text.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  function position(n) {
    return n === 0 ? 'tepat di himen' : `${POPQ.fmtLen(Math.abs(n))} cm di ${n < 0 ? 'atas' : 'bawah'} himen`;
  }

  function summary(v, r) {
    if (r.stage === 0) return 'Tidak ditemukan prolaps organ panggul.';
    const parts = r.parts.map(p => p === 'Uterus / serviks' ? 'serviks' : p.toLowerCase());
    const list = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' dan ' + parts[parts.length - 1] : parts[0];
    return `Prolaps organ panggul stadium ${r.stage}. Tepi terdepan: ${list}, ${position(r.leadingValue)} (${POPQ.fmt(r.leadingValue)} cm).`;
  }
  return { read, note, position, summary };
});
