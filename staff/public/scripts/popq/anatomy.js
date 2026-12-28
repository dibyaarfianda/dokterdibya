/* Ilustrasi potongan sagital panggul, digambar langsung dari nilai POP-Q.
 * t = posisi dalam cm terhadap himen (negatif = di dalam), x = geser lateral dalam px. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./popq-logic.js'));
  else root.Anatomy = factory(root.POPQ);
})(typeof self !== 'undefined' ? self : this, function (POPQ) {
  'use strict';
  const FOLD = 14, S = 24, HX = 322, HY = 440, A0 = -30;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, k) => a + (b - a) * k;
  const shift = t => t < 0 ? 7 * -t + 0.35 * t * t : 0;
  const M = (x, t) => [HX + shift(t) + x, HY + S * t];
  const f = n => n.toFixed(1);
  const line = (p, close) => 'M' + p.map(q => f(q[0]) + ' ' + f(q[1])).join('L') + (close ? 'Z' : '');

  function spline(p, closed, n) {
    n = n || 12;
    const out = [], L = p.length, at = i => closed ? p[(i + L) % L] : p[clamp(i, 0, L - 1)];
    for (let i = 0; i < (closed ? L : L - 1); i++) {
      const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
      const k = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const tan = (u, v) => { const m = Math.hypot(v[0] - u[0], v[1] - u[1]) || 1; const g = Math.min(m / 2, k) / m; return [(v[0] - u[0]) * g, (v[1] - u[1]) * g]; };
      const m1 = tan(a, c), m2 = tan(b, d);
      for (let j = 0; j < n; j++) {
        const t = j / n, t2 = t * t, t3 = t2 * t;
        const h1 = 2 * t3 - 3 * t2 + 1, h2 = t3 - 2 * t2 + t, h3 = -2 * t3 + 3 * t2, h4 = t3 - t2;
        out.push([0, 1].map(q => h1 * b[q] + h2 * m1[q] + h3 * c[q] + h4 * m2[q]));
      }
    }
    if (!closed) out.push(p[L - 1]);
    return out;
  }

  /* Dinding vagina. dir = 1 anterior (menonjol ke kanan/lumen), -1 posterior. */
  /* lo = nilai Aa/Ap. Bila dinding turun lebih jauh daripada lo, dinding naik dulu ke lo lalu melipat turun. */
  function wall(x0, m, r, end, dir, lo) {
    const rt = r / S, endT = (end[1] - HY) / S, fold = lo < 0 && endT > lo;
    const q = (dx, t) => M(x0 + dir * (dx + (fold ? FOLD : 0)), t);
    let p, apex;
    if (fold && m < endT && endT < -0.4) p = [q(0, 0), end];
    else if (m <= -3) {
      const span = Math.min(endT, -3.6);
      p = [q(0, 0), q(2, -1.5), q(0, -3)];
      if (endT < -5) p.push(q(3, lerp(-3, span, 0.5)));
      if (endT > -3) p = [q(0, 0)].concat(endT < 0 ? [q(3, endT * 0.5)] : []);
    } else if (endT > m - 0.6 && endT > -1) {
      const b = clamp(endT, 0, 4) * 6;
      p = endT > 0.6 ? [q(0, 0), q(-b, endT * 0.3), q(-b * 0.9, endT * 0.7)] : [q(0, 0), q(2, endT * 0.5)];
      if (m > endT) { p.push([lerp(p[p.length - 1][0], end[0], 0.55), HY + S * m]); apex = p.length - 1; }
    } else if (m >= 0.8) {
      const b = Math.min(m, 3) * 5;
      p = [q(0, 0), q(-b, Math.max(m * 0.45, m - rt * 1.6)), q(-b + r * 0.3, m - rt * 0.35), q(-b + r, m), q(-b + r * 1.72, m - rt * 0.4),
        q(-b + r * 2, m - rt * 1.4)];
      apex = 3;
      if (m > 2.5) p.push(q(-b * 0.6 + r * 1.8, Math.min(0, m - rt * 2.4)));
      if (endT < -4) p.push(q(r * 1.2, -2.4));
    } else {
      p = [q(0, 0), q(1, m * 0.5), q(r * 0.35, m - 0.22), q(r * 1.05, m), q(r * 1.8, m - 0.75), q(r * 1.7, m - 1.9)];
      apex = 3;
      if (endT > m - 2.4) p.length = 5;
    }
    if (p[p.length - 1] !== end) p.push(end);
    const ap = apex === undefined ? null : p[apex];
    let lead = 0;
    if (fold) {
      const u = (dx, t) => M(x0 + dir * dx, t), up = [u(0, 0), u(-1, lo * 0.55), u(FOLD * 0.45, lo), u(FOLD, lo * 0.55)];
      lead = up.length - 1;
      p = up.concat(p.slice(1).filter(c => (c[1] - HY) / S > lo * 0.5 || c === end));
    }
    return { pts: spline(p), apex: ap, fold, lead: lead * 12 };
  }

  const inset = (poly, d) => poly.map((p, i) => {
    const a = poly[Math.max(0, i - 1)], b = poly[Math.min(poly.length - 1, i + 1)];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [p[0] + (b[1] - a[1]) / l * d, p[1] - (b[0] - a[0]) / l * d];
  });
  const levelPt = (poly, t) => {
    const y = HY + S * t;
    for (let i = 1; i < poly.length; i++) {
      const a = poly[i - 1], b = poly[i];
      if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) { const k = (y - a[1]) / (b[1] - a[1]); return [lerp(a[0], b[0], k), y]; }
    }
    return poly.reduce((u, v) => Math.abs(v[1] - y) < Math.abs(u[1] - y) ? v : u);
  };

  function layout(v) {
    const mA = Math.max(v.Aa, v.Ba), mP = Math.max(v.Ap, v.Bp), C = v.C;
    const D = v.uterus ? Math.min(v.D, C) : C;
    const rad = m => m <= -3 ? 0 : clamp(9 + (m + 3) * 3.6, 0, 38);
    const rA = rad(mA), rP = rad(mP);
    const out = m => clamp((m + 1.5) / 1.5, 0, 1);
    const slim = C > mA - 0.6 && C > -1 ? 0.25 : 1, slimP = D > mP - 0.6 && D > -1 ? 0.25 : 1;
    const foldA = v.Aa < 0 && C - (v.uterus ? 0.9 : 0.3) > v.Aa, foldP = v.Ap < 0 && D > v.Ap;
    const aW = 2 * rA * out(mA) * slim + (foldA ? FOLD + 8 : 0), pW = 2 * rP * out(mP) * slimP + (foldP ? FOLD + 8 : 0);
    const cW = lerp(4, v.uterus ? lerp(46, 78, clamp(C / 4, 0, 1)) : 40, clamp((C + 2.5) / 2.5, 0, 1));
    const P0 = Math.max(A0 + 38 + v.gh * 9, A0 + aW + cW + pW);
    const inner = lerp((A0 + P0) / 2 + (rA - rP) * 0.35, A0 + aW + (P0 - pW - A0 - aW) / 2, clamp((C + 4) / 3, 0, 1));
    const tip = M(inner, C);
    const ang = v.uterus ? lerp(-62, -3, clamp((C + 8) / 8, 0, 1)) * Math.PI / 180 : 0;
    const loc = (x, y) => [tip[0] + x * Math.cos(ang) - y * Math.sin(ang), tip[1] + x * Math.sin(ang) + y * Math.cos(ang)];
    let eA, eP, fornix;
    if (v.uterus) {
      eA = loc(-19, -20);
      fornix = M(inner + 25, D);
      if (fornix[1] > tip[1] - 14) fornix[1] = tip[1] - 14;
      eP = fornix;
    } else { eA = [tip[0] - 20, tip[1] + (C > 0 ? -7 : 7)]; eP = [tip[0] + 20, tip[1] + (C > 0 ? -7 : 7)]; fornix = tip; }
    const ant = wall(A0, mA, rA, eA, 1, v.Aa), post = wall(P0, mP, rP, eP, -1, v.Ap);
    return { v, mA, mP, C, D, rA, rP, P0, tip, ang, loc, eA, eP, fornix, ant, post, anusX: HX + clamp(P0 + v.pb * 17, P0 + 22, 250) };
  }

  function bladder(g) {
    const k = clamp((g.mA + 3) / 6, 0, 1), N = M(A0 - 17, lerp(-3.4, -1.3, k));
    const eT = (g.eA[1] - HY) / S, p = [N];
    const sac = !g.ant.fold && g.C > 1 && g.C > g.mA - 0.6;
    if (g.mA > -2.5 && g.ant.apex) {
      const ins = inset(g.ant.pts, 14), ay = g.ant.apex[1];
      const cut = ins.filter((q, i) => i > 8 + g.ant.lead && i <= 72 + g.ant.lead && g.ant.pts[i][1] > ay - g.rA * 1.7 && g.ant.pts[i][1] > N[1] - 6);
      for (let i = 0; i < cut.length; i += 5) p.push(cut[i]);
    } else if (sac) {
      const d = clamp(g.C * 0.55, 0.6, 3.6);
      p.push(M(A0 - 3 - d * 1.6, d * 0.5), M(A0 + 6, d), M(A0 + 22, d * 0.45), M(A0 + 20, -1.4));
    }
    const rearT = clamp(eT + 1.4, -6.6, -4.6), rx = eT > -3 ? A0 + 6 : A0 - 12 + (g.mA > -3 ? g.rA * 0.9 * (eT > -6 ? 0.4 : 1) : 0);
    if (g.mA <= -2.5 && !sac) p.push(M(A0 - 18, -4.4));
    const top = 262 + k * 14 + (sac ? 10 : 0);
    p.push(M(rx, rearT + 0.4), [M(rx, rearT)[0] - 12, Math.max(top + 6, M(rx, rearT)[1] - 24)], [264, top - 4], [212, top + 28], [226, top + 66 + k * 8], [268, top + 90 + k * 14]);
    return { pts: spline(p, true, 8), neck: N };
  }

  function rectum(g) {
    const ax = g.anusX, p = [[ax - 6, HY + 12], [ax - 9, HY - 24]];
    const clear = q => [Math.max(q[0], Math.min(levelPt(g.post.pts, (q[1] - HY) / S)[0] + 18, 462)), q[1]];
    if (g.mP > -2.5 && g.post.apex) {
      const ins = inset(g.post.pts, -14), ay = g.post.apex[1];
      const cut = ins.filter((q, i) => i > 8 + g.post.lead && g.post.pts[i][1] > ay - g.rP * 1.8);
      for (let i = 0; i < cut.length; i += 6) p.push(cut[i]);
      p.push(clear(M(clamp(g.P0 + 8, 34, 50), Math.min(-5.4, g.mP - 3.4))));
    } else p.push(M(g.P0 + 22, -2.4), clear(M(clamp(g.P0 + 22, 40, 56), -4.6)));
    p.push(clear(M(clamp(g.P0, 26, 34) + 26, -7.6)), [500, 190], [508, 132], [538, 118], [560, 150], [556, 220], [518, 292], [clamp(ax + 40, 456, 500), 368], [ax + 13, HY - 30], [ax + 7, HY + 12]);
    return spline(p, true, 9);
  }

  const UT = [[0, 0], [15, -3], [20, -16], [16, -40], [22, -64], [38, -92], [38, -122], [20, -141], [0, -145]];
  function uterus(g) {
    const half = UT.map(p => g.loc(p[0], p[1])), left = UT.slice(1, -1).reverse().map(p => g.loc(-p[0], p[1]));
    const body = spline(half.concat(left), true, 8);
    const cav = spline([[0, -2], [3, -36], [5, -62], [15, -108], [0, -116], [-15, -108], [-5, -62], [-3, -36]].map(p => g.loc(p[0], p[1])), true, 6);
    return `<path class="a-uterus" d="${line(body, true)}"/><path class="a-cavity" d="${line(cav, true)}"/>`;
  }

  function dot(p, text, dx, dy, on, dim) {
    const anchor = dx < 0 ? 'end' : dx > 0 ? 'start' : 'middle';
    return `<g class="a-pt${on ? ' on' : ''}${dim ? ' dim' : ''}"><circle cx="${f(p[0])}" cy="${f(p[1])}" r="${on ? 8 : 6}"/>` +
      `<text x="${f(p[0] + dx)}" y="${f(p[1] + dy)}" text-anchor="${anchor}">${text}</text></g>`;
  }
  function measure(a, b, text, tx, ty, on, dim) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / l * 7, ny = (b[0] - a[0]) / l * 7;
    const cap = p => `M${f(p[0] - nx)} ${f(p[1] - ny)}L${f(p[0] + nx)} ${f(p[1] + ny)}`;
    return `<g class="a-ms${on ? ' on' : ''}${dim ? ' dim' : ''}"><path d="M${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}${cap(a)}${cap(b)}"/>` +
      `<text x="${f(tx)}" y="${f(ty)}" text-anchor="middle">${text}</text></g>`;
  }

  function points(g, o) {
    const v = g.v, hi = o.highlight, st = k => [hi === k, !!hi && hi !== k];
    let s = '';
    const pair = (a, b, w, side) => {
      const m = Math.max(v[a], v[b]), at = k => v[k] === m && w.apex ? w.apex : levelPt(w.pts, v[k]);
      if (v[a] === v[b]) {
        const on = hi === a || hi === b;
        s += dot(at(a), on ? hi : a + ', ' + b, 13 * side, 6, on, !!hi && !on);
      } else { s += dot(at(a), a, 13 * side, 6, ...st(a)); s += dot(at(b), b, 13 * side, v[b] === m ? 20 : 6, ...st(b)); }
    };
    if (o.measures) {
      const meat = [M(A0 - 14, 0)[0], HY + 34], hp = [M(g.P0, 0)[0], HY + 34], an = [g.anusX, HY + 34];
      s += measure(meat, hp, 'gh', (meat[0] + hp[0]) / 2, HY + 60, ...st('gh'));
      s += measure([hp[0] + 3, HY + 34], an, 'pb', (hp[0] + an[0]) / 2 + 2, HY + 60, ...st('pb'));
      const top = v.uterus ? [g.fornix[0] - 6, g.fornix[1] + 4] : [g.tip[0], g.tip[1] + 6], c = (A0 + g.P0) / 2, [on, dim] = st('tvl');
      const cv = spline([M(c, -0.2), M(c + 1, -4), M(c + 4, -7), top]), e = cv[0];
      s += `<g class="a-ms tvl${on ? ' on' : ''}${dim ? ' dim' : ''}"><path d="${line(cv)}M${f(e[0] - 8)} ${f(e[1])}h16M${f(top[0] - 8)} ${f(top[1])}h14"/><text x="${f(M(c, -5.4)[0])}" y="${f(M(c, -5.4)[1])}" text-anchor="middle">tvl</text></g>`;
    }
    pair('Aa', 'Ba', g.ant, -1); pair('Ap', 'Bp', g.post, 1);
    s += dot(g.tip, 'C', v.C > 0 ? 0 : -14, v.C > 0 ? 27 : 18, ...st('C'));
    if (v.uterus) s += dot(g.fornix, 'D', 13, -4, ...st('D'));
    return s;
  }

  function overlay(g, b, kind) {
    const N = b.neck, U = M(A0 - 14, 0.1), mid = k => [lerp(N[0], U[0], k), lerp(N[1], U[1], k)];
    const arrows = [[188, 218], [219, 204], [250, 200]].map(p => `<path class="o-arrow" d="M${p[0]} ${p[1]}v34m-7 -9l7 10l7 -10"/>`).join('');
    const tag = (x, y, t, px, py) => `<g class="o-tag"><path d="M${f(x + Math.sign(px - x) * (t.length * 5.6 + 6))} ${y - 13}L${f(px)} ${f(py)}"/><text x="${x}" y="${y - 7}" text-anchor="middle">${t}</text></g>`;
    const seg = (w, from, to, d) => { const a = inset(w.pts, d).slice(Math.floor(w.pts.length * from), Math.ceil(w.pts.length * to)); return `<path class="o-mesh" d="${line(a)}"/>`; };
    const m = mid(0.55);
    switch (kind) {
      case 'kontinen': return arrows + tag(128, 470, 'Uretra tertutup', ...mid(0.6));
      case 'iut': return arrows + `<path class="o-leak" d="${line([N, U])}"/>` +
        [[-3, 26], [5, 48], [-6, 72]].map(d => `<path class="o-drop" d="M${f(U[0] + d[0])} ${f(U[1] + d[1])}c6 9 6 15 0 15s-6 -6 0 -15z"/>`).join('') + tag(128, 500, 'Urine keluar', U[0] - 8, U[1] + 34);
      case 'sling': return arrows + `<path class="o-arm" d="${line(spline([[m[0] + 9, m[1]], [m[0] - 14, m[1] + 6], [256, 376], [226, 344], [200, 312], [160, 262]]))}"/>` +
        `<path class="o-sling" d="${line([[mid(0.38)[0] + 11, mid(0.38)[1]], [mid(0.72)[0] + 11, mid(0.72)[1]]])}"/>` + tag(128, 500, 'Sling', m[0] + 8, m[1] + 6);
      case 'bulking': { const c = mid(0.2); return arrows + `<ellipse class="o-bulk" cx="${f(c[0] - 7)}" cy="${f(c[1])}" rx="6" ry="13"/><ellipse class="o-bulk" cx="${f(c[0] + 6)}" cy="${f(c[1])}" rx="6" ry="13"/>` + tag(128, 500, 'Bulking agent', c[0] - 9, c[1] + 6); }
      case 'graft-anterior': { const p = inset(g.ant.pts, 11)[Math.floor(g.ant.pts.length * 0.7)]; return seg(g.ant, 0.36, 0.97, 11) + tag(140, 212, 'Graft', p[0], p[1]); }
      case 'graft-posterior': { const p = inset(g.post.pts, -11)[Math.floor(g.post.pts.length * 0.55)]; return seg(g.post, 0.3, 0.93, -11) + tag(604, 520, 'Graft', p[0], p[1]); }
      case 'graft-puncak': {
        const t = g.tip, tail = spline([[t[0] + 1, t[1] - 13], [t[0] + 34, t[1] - 62], [500, 100], [566, 70]]);
        const arm = (w, from, d) => line(inset(w.pts, d).slice(Math.floor(w.pts.length * from), -3).concat([tail[0]]));
        return `<path class="o-mesh" d="${arm(g.ant, 0.6, 11)}${arm(g.post, 0.55, -11)}${line(tail)}"/><circle class="o-pin" cx="566" cy="70" r="5"/><circle class="o-pin" cx="556" cy="75" r="5"/>` + tag(330, 92, 'Graft ke sakrum', 484, 116);
      }
    }
    return '';
  }

  function render(v, o) {
    o = o || {};
    const g = layout(v), b = bladder(g), P0 = g.P0, ax = g.anusX, sac = g.D > 0.4, out = g.C > 0.4;
    const lx = M(A0 - 34, 0)[0], U = M(A0 - 14, 0.1), hp = M(P0, 0);
    const body = `M34 0C36 150 82 262 142 340C186 396 ${f(lx - 40)} ${HY + 2} ${f(lx)} ${HY + 8}Q${f(lx + 14)} ${HY + 10} ${f(U[0] - 2)} ${HY}L${f(hp[0])} ${HY}` +
      `C${f(hp[0] + 6)} ${HY + 18} ${f(ax - 16)} ${HY + 22} ${f(ax)} ${HY + 9}C${f(ax + 24)} ${HY + 30} ${f(ax + 60)} ${HY + 24} ${f(Math.max(ax + 100, 540))} ${HY - 14}C660 372 700 268 682 164C672 98 640 44 618 0Z`;
    const pouch = [Math.min(g.fornix[0] + (v.uterus ? 14 : 8), 505), g.fornix[1] - (v.uterus ? 4 : 18)];
    const cav = `M62 0C72 130 116 214 196 280C240 ${f(b.neck[1] - 60)} 320 290 ${f(g.eA[0] - 8)} ${f(Math.min(g.eA[1] - 12, 330))}` +
      (v.uterus ? `L${f(g.loc(0, -34)[0])} ${f(g.loc(0, -34)[1])}L${f(lerp(g.fornix[0], g.loc(16, -30)[0], 0.45))} ${f(g.fornix[1] - 12)}` : '') + `L${f(pouch[0])} ${f(pouch[1])}C${f(pouch[0] + 10)} ${f(pouch[1] - 40)} 474 190 488 140C500 92 560 100 556 60L540 0Z`;
    const tissue = (w, d) => { const e = w.pts[w.pts.length - 1], s0 = w.pts[0]; return line(w.pts.concat([[e[0] + d * 40, e[1]], [s0[0] + d * 40, s0[1]]]), true); };
    const hook = v.uterus ? spline([g.fornix, [lerp(g.fornix[0], g.loc(16, -30)[0], 0.45), g.fornix[1] - 8], g.loc(16, -30)]) : [];
    const lumen = sac ? '' : line([M(A0, 0), hp].concat([M(P0 + 4, -3), v.uterus ? [g.fornix[0] + 3, g.fornix[1]] : g.eP]).concat([...(v.uterus && !sac ? hook.map(q => [q[0], Math.min(q[1], HY)]) : []), [g.tip[0], Math.min(g.tip[1], HY)], [g.eA[0] - 3, Math.min(g.eA[1], HY)], M(A0 - 3, -3)]), true);
    const vert = [[576, 0, 26, 56, 16], [600, 66, 25, 50, 20], [618, 124, 22, 44, 12], [628, 176, 19, 38, 4], [630, 222, 15, 32, -6], [624, 260, 11, 26, -16]];
    const bone = vert.map(q => `<rect x="${q[0] - q[2]}" y="${q[1]}" width="${q[2] * 2}" height="${q[3]}" rx="8" transform="rotate(${-q[4]} ${q[0]} ${q[1] + q[3] / 2})"/>`).join('');
    const loops = [[170, 60, 40], [246, 44, 36], [318, 66, 38], [212, 122, 36], [392, 50, 36], [290, 134, 30], [446, 98, 26]]
      .map(c => `<circle cx="${c[0]}" cy="${c[1] + (v.uterus ? -14 : 14)}" r="${c[2]}"/>`).join('');
    const walls = [g.ant.pts, g.post.pts].map(p => line(p));
    const vault = v.uterus ? line(hook)
      : line(spline([g.eA, [g.tip[0], g.tip[1] - (g.C > 0 ? -3 : 6)], g.eP]));
    const all = walls.concat(vault);
    const ticks = []; for (let t = -10; t <= 10; t += 1) ticks.push(`<path d="M${t % 5 ? 14 : 8} ${HY + S * t}H22"/>` + (t % 5 ? '' : `<text x="27" y="${HY + S * t + 5}">${POPQ.fmt(t)}</text>`));
    const sacPoly = out ? `<path class="a-peri" d="${line(g.ant.pts.concat([g.tip], sac ? g.post.pts.slice().reverse() : [[g.tip[0] + 18, g.tip[1] - 20], [g.tip[0] + 18, HY]]), true)}"/>` +
      (!v.uterus && g.C > 2 ? `<g class="a-loops"><circle cx="${f(g.tip[0] + 14)}" cy="${f(HY + S * g.C * 0.42)}" r="${f(clamp(g.C * 4.2, 10, 27))}"/>${g.C > 5 ? `<circle cx="${f(g.tip[0] + 2)}" cy="${f(HY + S * g.C * 0.42 + 46)}" r="21"/>` : ''}</g>` : '') : '';

    return `<svg class="anatomy" viewBox="${o.viewBox || '0 0 720 720'}" role="img" aria-label="${o.label || 'Potongan sagital panggul'}" xmlns="http://www.w3.org/2000/svg">
<path class="a-thigh" d="M150 350C178 440 164 570 170 730H594C598 610 612 500 594 398Z"/>
<path class="a-fat a-body" d="${body}"/>
<path class="a-peri" d="${cav}"/>
<g class="a-loops">${loops}</g>
<g class="a-bone">${bone}<ellipse cx="206" cy="372" rx="40" ry="20" transform="rotate(38 206 372)"/></g>
<path class="a-lumen" d="${lumen}"/>
<path class="a-rectum" d="${line(rectum(g), true)}"/>
${sacPoly}${out ? '' : `<path class="a-fat" d="${tissue(g.ant, -1)}"/>`}${sac ? '' : `<path class="a-fat" d="${tissue(g.post, 1)}"/>`}
<path class="a-rectum" d="${line(rectum(g), true)}"/>
<path class="a-bladder" d="${line(b.pts, true)}"/>
<path class="a-urethra" d="${line([b.neck, U])}"/><path class="a-urethra-in" d="${line([b.neck, U])}"/>
${v.uterus ? uterus(g) : ''}
${all.map(d => `<path class="a-wall-o" d="${d}"/>`).join('')}${all.map(d => `<path class="a-wall" d="${d}"/>`).join('')}
${v.uterus ? '' : `<path class="a-scar" d="M${f(g.tip[0] - 9)} ${f(g.tip[1] - 10)}l4 9m5 -10v10m9 -9l-4 9"/>`}
${o.ruler === false ? '' : `<g class="a-ruler">${ticks.join('')}</g><g class="a-hymen"><path d="M60 ${HY}H712"/><text x="712" y="${HY - 8}" text-anchor="end">himen</text></g>`}
${o.overlay ? overlay(g, b, o.overlay) : ''}${o.points ? points(g, o) : ''}
</svg>`;
  }
  return { render };
});
