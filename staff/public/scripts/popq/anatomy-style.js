/* Colours and lines of the POP-Q drawing: CSS for the exam form, plain values for the PDF report. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AnatomyStyle = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const round = { cap: 'round', join: 'round' };
  /* Key: class of the element, or "class of its group" + tag. */
  const RULES = {
    'a-thigh': { fill: '#ecd9cd', stroke: '#d8bba9', width: 3 },
    'a-fat': { fill: '#f7e9cf' },
    'a-body': { stroke: '#c99f87', width: 4 },
    'a-peri': { fill: '#e9cfd3' },
    'a-loops circle': { fill: '#e2bcc2', stroke: '#cfa0a9', width: 1.5 },
    'a-bone rect': { fill: '#efeadd', stroke: '#b9ad92', width: 2 },
    'a-bone ellipse': { fill: '#efeadd', stroke: '#b9ad92', width: 2 },
    'a-lumen': { fill: '#6d2438' },
    'a-rectum': { fill: '#c39a72', stroke: '#87603c', width: 4, join: 'round' },
    'a-bladder': { fill: '#a9d0de', stroke: '#3f7d95', width: 5, join: 'round' },
    'a-urethra': { stroke: '#3f7d95', width: 15, cap: 'round' },
    'a-urethra-in': { stroke: '#d8ebf1', width: 4, cap: 'round' },
    'a-uterus': { fill: '#e79aa6', stroke: '#93384e', width: 3.5 },
    'a-cavity': { fill: '#93384e' },
    'a-wall-o': { stroke: '#8c2f48', width: 12, ...round },
    'a-wall': { stroke: '#f0899b', width: 7, ...round },
    'a-scar': { stroke: '#3a0f1d', width: 2.5, cap: 'round' },
    'a-ruler path': { stroke: '#5d6b7e', width: 1.5 },
    'a-ruler text': { fill: '#435064', size: 15 },
    'a-hymen path': { stroke: '#17325c', width: 2, dash: [3, 6] },
    'a-hymen text': { fill: '#17325c', size: 16, bold: true },
    'a-pt circle': { fill: '#17325c', stroke: '#ffffff', width: 2.5 },
    'a-pt text': { fill: '#17325c', size: 20, bold: true, halo: 5 },
    'a-ms text': { fill: '#17325c', size: 20, bold: true, halo: 5 },
    'a-ms path': { stroke: '#17325c', width: 2.5 },
    'tvl path': { stroke: '#ffffff', width: 2.5 }
  };
  function css(scope) {
    return Object.keys(RULES).map(key => {
      const s = RULES[key], d = [];
      d.push(`fill:${s.fill || (s.size ? '#000' : key === 'a-body' ? '' : 'none')}`);
      if (s.stroke) d.push(`stroke:${s.stroke}`, `stroke-width:${s.width}`);
      if (s.cap) d.push(`stroke-linecap:${s.cap}`);
      if (s.join) d.push(`stroke-linejoin:${s.join}`);
      if (s.dash) d.push(`stroke-dasharray:${s.dash.join(' ')}`);
      if (s.size) d.push(`font-size:${s.size}px`, `font-weight:${s.bold ? 700 : 400}`);
      if (s.halo) d.push('paint-order:stroke', 'stroke:#fff', `stroke-width:${s.halo}px`, 'stroke-linejoin:round');
      return `${scope} .${key}{${d.filter(x => !/:$/.test(x)).join(';')}}`;
    }).join('\n') + `\n${scope} .a-pt.on circle{fill:#d6246e}\n${scope} .a-pt.on text,${scope} .a-ms.on text{fill:#b3155a}\n` +
      `${scope} .a-ms.on path{stroke:#d6246e;stroke-width:4}\n${scope} .a-pt.dim,${scope} .a-ms.dim{opacity:.3}`;
  }
  return { RULES, css };
});
