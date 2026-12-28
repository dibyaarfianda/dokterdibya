/* Logika POP-Q: stadium, tepi terdepan, dan pemeriksaan konsistensi.
 * Acuan: Bump dkk., Am J Obstet Gynecol 1996;175(1):10-7. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.POPQ = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const POINTS = {
    Aa:  { min: -3,  max: 3,  label: 'dinding anterior', name: 'Titik Aa',
      desc: 'Titik di garis tengah dinding anterior vagina, 3 cm di proksimal meatus uretra eksternus. Setara dengan lokasi lipatan uretrovesika.' },
    Ba:  { min: -3,  max: 9,  label: 'dinding anterior', name: 'Titik Ba',
      desc: 'Posisi paling distal dari sisa dinding anterior vagina bagian atas, antara puncak vagina atau forniks anterior dan titik Aa.' },
    C:   { min: -10, max: 10, label: 'serviks / puncak', name: 'Titik C',
      desc: 'Tepi paling distal serviks, atau puncak vagina (jaringan parut cuff) setelah histerektomi total.' },
    gh:  { min: 1.5, max: 6,  label: 'hiatus genital', name: 'Hiatus genital (gh)',
      desc: 'Jarak dari tengah meatus uretra eksternus ke himen di garis tengah posterior.' },
    pb:  { min: 1,   max: 5,  label: 'badan perineum', name: 'Badan perineum (pb)',
      desc: 'Jarak dari tepi posterior hiatus genital ke tengah lubang anus.' },
    tvl: { min: 6,   max: 13, label: 'panjang vagina total', name: 'Panjang vagina total (tvl)',
      desc: 'Kedalaman terbesar vagina saat titik C atau D dikembalikan ke posisi normal. Satu-satunya ukuran yang tidak diambil saat mengejan.' },
    Ap:  { min: -3,  max: 3,  label: 'dinding posterior', name: 'Titik Ap',
      desc: 'Titik di garis tengah dinding posterior vagina, 3 cm di proksimal himen.' },
    Bp:  { min: -3,  max: 7,  label: 'dinding posterior', name: 'Titik Bp',
      desc: 'Posisi paling distal dari sisa dinding posterior vagina bagian atas, antara puncak vagina atau forniks posterior dan titik Ap.' },
    D:   { min: -10, max: 10, label: 'forniks posterior', name: 'Titik D',
      desc: 'Forniks posterior (kavum Douglas), setinggi perlekatan ligamentum sakrouterina. Tidak diukur bila serviks sudah tidak ada.' }
  };
  const ORDER = ['Aa', 'Ba', 'C', 'gh', 'pb', 'tvl', 'Ap', 'Bp', 'D'];
  const NORMAL = { uterus: true, Aa: -3, Ba: -3, C: -8, gh: 2, pb: 3, tvl: 10, Ap: -3, Bp: -3, D: -10 };

  const P = (group, stage, uterus, v) => ({ group, stage, name: group + ', stadium ' + stage,
    values: { uterus, Aa: v[0], Ba: v[1], C: v[2], gh: v[3], pb: v[4], tvl: v[5], Ap: v[6], Bp: v[7], D: uterus ? v[8] : null } });
  const PRESETS = [
    P('Prolaps uteri', 1, true, [-2, -2, -6, 3, 3, 10, -2, -2, -8]),
    P('Prolaps uteri', 2, true, [1, 1, 0, 4, 1, 10, 1, 1, -2]),
    P('Prolaps uteri', 3, true, [2, 3, 4, 5, 1, 10, 2, 2, 1]),
    P('Prolaps uteri', 4, true, [3, 5, 8, 6, 1, 10, 3, 5, 5]),
    P('Dinding anterior', 1, true, [-2, -2, -7, 2, 3, 10, -2, -2, -9]),
    P('Dinding anterior', 2, true, [-1, -1, -5, 3, 2, 10, -1, -1, -7]),
    P('Dinding anterior', 3, true, [1, 2, -5, 4, 3, 10, -1, -1, -7]),
    P('Dinding posterior', 1, true, [-3, -3, -7, 3, 2, 10, -2, -2, -9]),
    P('Dinding posterior', 2, true, [-2, -2, -6, 3, 2, 10, 0, 0, -8]),
    P('Dinding posterior', 3, true, [-2, -2, -5, 5, 1, 10, 3, 4, -7]),
    P('Puncak vagina', 1, false, [-2, -2, -4, 3, 2, 9, -2, -2]),
    P('Puncak vagina', 2, false, [0, 0, -3, 3, 2, 9, -1, -1]),
    P('Puncak vagina', 3, false, [3, 4, 3, 5, 2, 9, -1, -1]),
    P('Puncak vagina', 4, false, [3, 4, 7, 5, 2, 9, 0, 0]),
    P('Dinding anterior (tanpa uterus)', 1, false, [-2, -2, -8, 3, 3, 9, -2, -2]),
    P('Dinding anterior (tanpa uterus)', 2, false, [-1, -1, -7, 3, 2, 9, -1, -1]),
    P('Dinding anterior (tanpa uterus)', 3, false, [1, 2, -6, 4, 3, 9, -1, -1]),
    P('Dinding posterior (tanpa uterus)', 1, false, [-3, -3, -8, 3, 2, 9, -2, -2]),
    P('Dinding posterior (tanpa uterus)', 2, false, [-2, -2, -7, 4, 2, 9, 1, 1]),
    P('Dinding posterior (tanpa uterus)', 3, false, [-2, -2, -6, 5, 1, 9, 3, 4])
  ];

  function assess(v) {
    const ant = Math.max(v.Aa, v.Ba), post = Math.max(v.Ap, v.Bp);
    const edge = Math.max(ant, post, v.C);
    const limit = v.tvl - 2;
    const wallsNormal = ant === -3 && post === -3;
    /* C atau D normal, tetapi serviks yang sudah mencapai −1 cm tidak pernah disebut stadium 0. */
    const apexNormal = v.C < -1 && (v.C <= -limit || (v.uterus && v.D !== null && v.D <= -limit));
    const byEdge = e => e >= limit ? 4 : e > 1 ? 3 : e >= -1 ? 2 : 1;
    const stage = wallsNormal && apexNormal ? 0 : byEdge(edge);
    const low = (a, b) => v[b] >= v[a] ? b : a;
    const compartments = [
      { name: 'Anterior', point: low('Aa', 'Ba'), value: ant, stage: ant === -3 ? 0 : byEdge(ant) },
      { name: 'Apikal', point: 'C', value: v.C, stage: apexNormal ? 0 : byEdge(v.C) },
      { name: 'Posterior', point: low('Ap', 'Bp'), value: post, stage: post === -3 ? 0 : byEdge(post) }
    ];

    const apexName = v.uterus ? 'Uterus / serviks' : 'Puncak vagina';
    let parts = [];
    if (stage > 0) {
      if (wallsNormal) parts = [apexName];
      else {
        if (v.C === edge) parts.push(apexName);
        if (ant === edge) parts.push('Dinding anterior');
        if (post === edge) parts.push('Dinding posterior');
      }
    }
    return { stage, edge, leadingValue: wallsNormal && stage > 0 ? v.C : edge, limit, parts, compartments, leading: parts.length ? parts.join(' + ') : 'Tidak ada' };
  }

  function warnings(v) {
    const w = [];
    if (v.Ba < v.Aa) w.push('Ba lebih proksimal daripada Aa. Ba adalah titik paling distal dari sisa dinding anterior, jadi biasanya sama dengan atau lebih besar daripada Aa.');
    if (v.Bp < v.Ap) w.push('Bp lebih proksimal daripada Ap. Bp biasanya sama dengan atau lebih besar daripada Ap.');
    if (Math.abs(v.C) > v.tvl) w.push('Nilai C melebihi panjang vagina total (tvl).');
    if (v.uterus && Math.abs(v.D) > v.tvl) w.push('Nilai D melebihi panjang vagina total (tvl).');
    if (v.uterus && v.D > v.C) w.push('D lebih distal daripada C. Forniks posterior biasanya terletak lebih proksimal daripada serviks.');
    if (v.Ba > v.tvl || v.Bp > v.tvl) w.push('Ba atau Bp melebihi panjang vagina total (tvl).');
    return w;
  }

  const STAGE_TEXT = [
    'Tidak ada prolaps. Aa, Ba, Ap, dan Bp di −3 cm, sedangkan C atau D berada di −⁠(tvl − 2) cm atau lebih tinggi.',
    'Kriteria stadium 0 tidak terpenuhi, dan bagian paling distal masih lebih dari 1 cm di atas himen.',
    'Bagian paling distal berada antara 1 cm di atas dan 1 cm di bawah himen.',
    'Bagian paling distal lebih dari 1 cm di bawah himen, tetapi kurang dari tvl − 2 cm.',
    'Eversi total atau hampir total. Bagian paling distal mencapai tvl − 2 cm atau lebih.'
  ];
  const fmt = n => n === null ? '–' : (n > 0 ? '+' : n < 0 ? '−' : '') + String(Math.abs(n)).replace('.', ',');
  const fmtLen = n => String(n).replace('.', ',');
  return { POINTS, ORDER, NORMAL, PRESETS, STAGE_TEXT, assess, warnings, fmt, fmtLen };
});
