// ORDER FLOW PRO — Background Web Worker (RingBuffer + Diagonal 300% Imbalance + Absorption + 70% VP)
class RingBuffer {
  constructor(cap = 30000) {
    this.cap = cap;
    this.buf = new Array(cap);
    this.head = 0;
    this.size = 0;
  }
  push(item) {
    this.buf[this.head] = item;
    this.head = (this.head + 1) % this.cap;
    if (this.size < this.cap) this.size++;
  }
  pushBatch(items) {
    for (let i = 0; i < items.length; i++) this.push(items[i]);
  }
  toArray() {
    if (this.size < this.cap) return this.buf.slice(0, this.size);
    return this.buf.slice(this.head).concat(this.buf.slice(0, this.head));
  }
  clear() {
    this.head = 0;
    this.size = 0;
  }
}

const ring = new RingBuffer(30000);

function computeOrderFlow(tickStep = 0.5) {
  const ticks = ring.toArray();
  if (!ticks.length) {
    return { count: 0, cvd: 0, delta: 0, poc: 0, vah: 0, val: 0, imbPct: 0, buyImb: 0, sellImb: 0, stackedBuy: 0, stackedSell: 0, absorption: null };
  }
  let cvd = 0, askVol = 0, bidVol = 0, hi = -Infinity, lo = Infinity;
  const bins = new Map();
  for (let i = 0; i < ticks.length; i++) {
    const tk = ticks[i];
    const p = Number(tk.p || 0), v = Number(tk.v || 0), s = tk.s > 0 ? 1 : -1;
    if (p > hi) hi = p;
    if (p < lo) lo = p;
    cvd += s * v;
    if (s > 0) askVol += v; else bidVol += v;
    const b = Math.round(p / tickStep) * tickStep;
    const cur = bins.get(b) || { vol: 0, ask: 0, bid: 0, delta: 0 };
    cur.vol += v;
    if (s > 0) cur.ask += v; else cur.bid += v;
    cur.delta += s * v;
    bins.set(b, cur);
  }
  const sorted = [...bins.entries()].sort((a, b) => a[0] - b[0]);
  let poc = sorted[0][0], maxV = -1, totV = 0;
  for (const [p, d] of sorted) {
    totV += d.vol;
    if (d.vol > maxV) { maxV = d.vol; poc = p; }
  }
  const pocIdx = sorted.findIndex(x => x[0] === poc);
  let loIdx = pocIdx, hiIdx = pocIdx, vaVol = sorted[pocIdx][1].vol;
  const target = totV * 0.70;
  while (vaVol < target && (loIdx > 0 || hiIdx < sorted.length - 1)) {
    const dn = loIdx > 0 ? sorted[loIdx - 1][1].vol : -1;
    const up = hiIdx < sorted.length - 1 ? sorted[hiIdx + 1][1].vol : -1;
    if (up >= dn) { hiIdx++; vaVol += sorted[hiIdx][1].vol; }
    else { loIdx--; vaVol += sorted[loIdx][1].vol; }
  }

  // Diagonal Bid/Ask Imbalance: Ask_i / Bid_{i-1} >= 300% and Bid_i / Ask_{i+1} >= 300%
  let buyImb = 0, sellImb = 0, curSB = 0, curSS = 0, stackedBuy = 0, stackedSell = 0;
  const avgBinV = totV / Math.max(1, sorted.length);
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i][1];
    const below = i > 0 ? sorted[i - 1][1] : null;
    const above = i < sorted.length - 1 ? sorted[i + 1][1] : null;
    const isBuyImb = below && cur.ask >= avgBinV * 0.5 && (below.bid <= 0 ? cur.ask > avgBinV : (cur.ask / below.bid) >= 3.0);
    const isSellImb = above && cur.bid >= avgBinV * 0.5 && (above.ask <= 0 ? cur.bid > avgBinV : (cur.bid / above.ask) >= 3.0);
    if (isBuyImb) { buyImb++; curSB++; if (curSB > stackedBuy) stackedBuy = curSB; } else curSB = 0;
    if (isSellImb) { sellImb++; curSS++; if (curSS > stackedSell) stackedSell = curSS; } else curSS = 0;
  }

  // Absorption & Exhaustion Detector at extremes (High/Low with >= 2.2x avg bin volume & opposing delta)
  let absorption = null;
  const topBin = sorted[sorted.length - 1], botBin = sorted[0];
  if (topBin && topBin[1].vol >= avgBinV * 2.2 && topBin[1].delta < 0) {
    absorption = { type: 'BEAR_ABS', price: topBin[0], volRatio: +(topBin[1].vol / Math.max(1e-9, avgBinV)).toFixed(1) };
  } else if (botBin && botBin[1].vol >= avgBinV * 2.2 && botBin[1].delta > 0) {
    absorption = { type: 'BULL_ABS', price: botBin[0], volRatio: +(botBin[1].vol / Math.max(1e-9, avgBinV)).toFixed(1) };
  }

  const tot = askVol + bidVol;
  return {
    count: ticks.length, cvd, delta: askVol - bidVol,
    poc, val: sorted[loIdx][0], vah: sorted[hiIdx][0],
    imbPct: tot > 0 ? Math.round(((askVol - bidVol) / tot) * 100) : 0,
    buyImb, sellImb, stackedBuy, stackedSell, absorption
  };
}

self.onmessage = e => {
  const msg = e.data || {};
  if (msg.type === 'reset') ring.clear();
  if (Array.isArray(msg.ticks)) ring.pushBatch(msg.ticks);
  self.postMessage({ type: 'of_stats', stats: computeOrderFlow(msg.tickStep || 0.5) });
};
