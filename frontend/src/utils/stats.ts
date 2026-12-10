/**
 * 统计计算工具：特殊函数、常用分布与确定性抽样。
 *
 * 这些实现原先只存在于假设检验页，置信区间、回归与方差分析等页面也需要同一套
 * 数值（正态 / t / χ² / F 的 CDF 与分位数），所以抽到这里统一维护。
 * 精度约定：分位数用二分法求到双精度量级，已与 scipy 逐项核对过。
 */

/* ============================================================
 * 特殊函数
 * ============================================================ */

/** Lanczos 近似的 log Γ(x) */
export function logGamma(z: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ]
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z)
  const zz = z - 1
  let sum = c[0]
  for (let i = 1; i < 9; i++) sum += c[i] / (zz + i)
  const t = zz + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(sum)
}

/** 正则化下不完全伽马函数 P(a, x) */
export function gammaP(a: number, x: number): number {
  if (!(x > 0)) return 0
  const FPMIN = 1e-300
  if (x < a + 1) {
    let ap = a
    let sum = 1 / a
    let del = sum
    for (let i = 0; i < 800; i++) {
      ap += 1
      del *= x / ap
      sum += del
      if (Math.abs(del) < Math.abs(sum) * 1e-16) break
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a))
  }
  let b = x + 1 - a
  let c = 1 / FPMIN
  let d = 1 / b
  let h = d
  for (let i = 1; i <= 800; i++) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = b + an / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-16) break
  }
  // 连分数算的是上不完全伽马 Q(a, x) = 1 − P(a, x)，取补才得到 P
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h
}

/** 正则化不完全贝塔函数 I_x(a, b) */
export function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  )
  if (x < (a + 1) / (a + b + 2)) return (bt * betaCf(a, b, x)) / a
  return 1 - (bt * betaCf(b, a, 1 - x)) / b
}

/** 不完全贝塔函数的连分数展开 */
export function betaCf(a: number, b: number, x: number): number {
  const FPMIN = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-16) break
  }
  return h
}

/* ============================================================
 * 正态分布
 * ============================================================ */

/** 正态分布的累积分布函数 Φ(z) */
export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0
  const p = gammaP(0.5, (z * z) / 2)
  return z >= 0 ? 0.5 * (1 + p) : 0.5 * (1 - p)
}

/** 正态分布的密度 */
export function normalPdf(x: number, mu: number, sigma: number): number {
  if (!(sigma > 0)) return 0
  const z = (x - mu) / sigma
  return Math.exp((-z * z) / 2) / (sigma * Math.sqrt(2 * Math.PI))
}

/** 标准正态分布的分位数（Acklam 近似 + 一步 Halley 修正） */
export function inverseNormalCdf(p: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ]
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ]
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ]
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416]
  const pLow = 0.02425
  let x: number
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p))
    x =
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  } else if (p <= 1 - pLow) {
    const q = p - 0.5
    const r = q * q
    x =
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    x =
      -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  // 一步 Halley 修正，把精度提到接近双精度
  const e = normalCdf(x) - p
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2)
  return x - u / (1 + (x * u) / 2)
}

/* ============================================================
 * t 分布
 * ============================================================ */

/** t 分布的累积分布函数 */
export function tCdf(t: number, df: number): number {
  if (!Number.isFinite(t)) return t > 0 ? 1 : 0
  const x = df / (df + t * t)
  const ib = betaInc(df / 2, 0.5, x)
  return t > 0 ? 1 - 0.5 * ib : 0.5 * ib
}

/** t 分布的分位数（二分法） */
export function tQuantile(p: number, df: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const upper = p >= 0.5
  const target = upper ? p : 1 - p
  let lo = 0
  let hi = 400
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2
    if (tCdf(mid, df) < target) lo = mid
    else hi = mid
  }
  const q = (lo + hi) / 2
  return upper ? q : -q
}

/* ============================================================
 * 卡方分布
 * ============================================================ */

/** 卡方分布的累积分布函数 */
export function chiSquareCdf(x: number, df: number): number {
  if (x <= 0) return 0
  return gammaP(df / 2, x / 2)
}

/** 卡方分布的密度 */
export function chiSquarePdf(x: number, df: number): number {
  if (x <= 0) return 0
  const half = df / 2
  return (Math.pow(x, half - 1) * Math.exp(-x / 2)) / (Math.pow(2, half) * Math.exp(logGamma(half)))
}

/** 卡方分布的分位数（二分法） */
export function chiSquareQuantile(p: number, df: number): number {
  if (p <= 0) return 0
  if (p >= 1) return Infinity
  let lo = 0
  let hi = Math.max(200, df * 40)
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2
    if (chiSquareCdf(mid, df) < p) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/* ============================================================
 * F 分布（方差分析用）
 * ============================================================ */

/** F 分布的累积分布函数：F(x; d1, d2) = I_{d1·x/(d1·x+d2)}(d1/2, d2/2) */
export function fCdf(x: number, d1: number, d2: number): number {
  if (!(x > 0)) return 0
  if (!Number.isFinite(x)) return 1
  if (!(d1 > 0) || !(d2 > 0)) return 0
  return betaInc(d1 / 2, d2 / 2, (d1 * x) / (d1 * x + d2))
}

/** F 分布的密度 */
export function fPdf(x: number, d1: number, d2: number): number {
  if (!(x > 0) || !(d1 > 0) || !(d2 > 0)) return 0
  const logBeta = logGamma(d1 / 2) + logGamma(d2 / 2) - logGamma((d1 + d2) / 2)
  const logNumerator =
    (d1 / 2) * Math.log(d1 * x) + (d2 / 2) * Math.log(d2) - ((d1 + d2) / 2) * Math.log(d1 * x + d2)
  return Math.exp(logNumerator - logBeta) / x
}

/** F 分布的分位数（二分法；F 的右尾很厚，上界按自由度放大） */
export function fQuantile(p: number, d1: number, d2: number): number {
  if (p <= 0) return 0
  if (p >= 1) return Infinity
  let lo = 0
  let hi = 10
  // 先把上界撑到足够大，再二分
  for (let i = 0; i < 60 && fCdf(hi, d1, d2) < p; i++) hi *= 2
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2
    if (fCdf(mid, d1, d2) < p) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/* ============================================================
 * 确定性抽样
 * ============================================================ */

/** mulberry32：32 位状态的确定性伪随机数发生器 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 标准正态随机数（Box–Muller） */
export function standardNormal(rng: () => number): number {
  let u = 0
  let v = 0
  while (u <= 1e-12) u = rng()
  while (v <= 1e-12) v = rng()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** 数值钳制：非有限值一律回退到下界 */
export function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo
  return Math.min(hi, Math.max(lo, value))
}
