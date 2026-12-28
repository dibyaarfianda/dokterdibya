'use strict';

const SHARED = '../../../public/scripts/popq/';
const POPQ = require(`${SHARED}popq-logic.js`);
const { read, note, summary } = require(`${SHARED}popq-exam.js`);

/* POP-Q lines of the resume. Plain "-" for minus: the resume PDF uses Helvetica, which has no U+2212. */
function popqResumeText(popq) {
    const { state, v } = read(popq);
    if (state !== 'ready') return '';
    const ascii = s => s.replace(/\u2212/g, '-').replace(/\u2060/g, '');
    const line = keys => `- ${keys.map(k => `${k} ${v[k] === null ? 'tidak diukur' : ['gh', 'pb', 'tvl'].includes(k) ? POPQ.fmtLen(v[k]) : ascii(POPQ.fmt(v[k]))}`).join(', ')}`;
    const remark = note(popq);
    return ['POP-Q (cm terhadap himen):', line(['Aa', 'Ba', 'C']), line(['gh', 'pb', 'tvl']), line(['Ap', 'Bp', 'D']),
        `- Uterus: ${v.uterus ? 'ada' : 'tidak ada'}`, ascii(summary(v, POPQ.assess(v))), ...(remark ? [`Catatan: ${ascii(remark)}`] : [])].join('\n');
}
module.exports = { popqResumeText };
