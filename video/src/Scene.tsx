import React, { useMemo } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion'
import { theme, themeFor } from './theme'
import type { Scene as SceneData } from './types'
import { FlowField, ParticleAtmosphere, DotGrid, LightSweep, Vignette } from './fx/backgrounds'
import { StarBall } from './StarBall'
import { LifterScene } from './LifterScene'
import { cameraPath, shake } from './fx/camera'
import { gridMask, iris } from './fx/transitions'
import { unit, clamp01 } from './fx/time'
import { keyedRandom } from './fx/motion-core.mjs'

/** 场景入场：带阻尼的弹簧 */
function useEnter(frame: number, delay = 0) {
  const { fps } = useVideoConfig()
  return spring({
    frame: Math.max(0, frame - delay),
    fps,
    config: { damping: 18, stiffness: 90, mass: 0.8 },
  })
}

/** 数字滚动：从 0 数到目标 */
function CountUp({ value, frame, delay = 0 }: { value: number; frame: number; delay?: number }) {
  const p = clamp01(interpolate(frame, [delay, delay + 24], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  }))
  const eased = 1 - Math.pow(1 - p, 3)
  const shown = value >= 100 ? Math.round(value * eased) : +(value * eased).toFixed(1)
  return <>{shown}</>
}

/** 活背景：按场景类型选不同运动语义，阅读区压低亮度 */
function LivingBackdrop({ kind, frame, accent, T }: {
  kind: SceneData['kind']; frame: number; accent: string; T: typeof theme
}) {
  const t = frame / 30
  const width = theme.width
  const height = theme.height
  const zones = [{ x: 60, y: 100, width: width - 120, height: height - 220, padding: 20, feather: 120, floor: 0.12 }]
  const color = accent
  const dark = T.paper === '#0B1020'

  return (
    <AbsoluteFill style={{ background: T.paper }}>
      {dark ? (
        // 深空：密集星场 + 缓慢漂移，天文题材的宇宙感
        <>
          <ParticleAtmosphere t={t} width={width} height={height} seed={`star-${kind}`} zones={zones}
            color={T.gold} count={220} radius={1.6} period={24} />
          <FlowField t={t} width={width} height={height} seed={`nebula-${kind}`} zones={zones}
            color={T.blue} lines={45} steps={22} stepLength={8} period={18} />
        </>
      ) : kind === 'formula' || kind === 'steps' ? (
        <FlowField t={t} width={width} height={height} seed={`flow-${kind}`} zones={zones}
          color={color} lines={70} steps={26} stepLength={6} period={14} />
      ) : (
        <ParticleAtmosphere t={t} width={width} height={height} seed={`p-${kind}`} zones={zones}
          color={color} count={110} radius={2} period={16} />
      )}
      {(kind === 'hook' || kind === 'insight') && (
        <DotGrid t={t} width={width} height={height} zones={zones} color={color}
          spacing={48} eventAt={0.3} amplitude={6} focus={[width / 2, height / 2]} />
      )}
      <Vignette strength={dark ? 0.42 : 0.18} />
      <div style={{ position: 'absolute', top: 0, left: 0, width: 8, height: '100%', background: accent }} />
    </AbsoluteFill>
  )
}

/** 页眉 */
function Header({ branch, category, T }: { branch: string; category: string; T: typeof theme }) {
  return (
    <div style={{
      position: 'absolute', top: 36, left: 56, right: 56,
      display: 'flex', justifyContent: 'space-between',
      fontFamily: T.fontSans, fontSize: 18, letterSpacing: 2, color: T.inkSoft,
    }}>
      <span>MATHINSIGHT · 数说热点</span>
      <span>{category} · {branch}</span>
    </div>
  )
}

/** 图表：SVG 逐条生长 + 数值滚动 */
function AnimatedChart({ chart, progress, frame }: {
  chart: NonNullable<SceneData['chart']>; progress: number; frame: number
}) {
  const w = 620, h = 260
  const n = chart.values.length
  const max = Math.max(...chart.values, 1)
  const min = Math.min(...chart.values, 0)
  const range = max - min || 1
  const color = chart.color || theme.accent
  const pts = chart.values.map((v, i) => {
    const x = n === 1 ? w / 2 : (i / (n - 1)) * w
    const y = h - ((v - min) / range) * (h - 30) - 15
    return `${x},${y}`
  })
  const barW = (w / n) * 0.6
  const maxIdx = chart.values.indexOf(max)

  return (
    <svg width={w} height={h} style={{ overflow: 'visible' }}>
      <line x1={0} y1={h} x2={w} y2={h} stroke={theme.line} strokeWidth={2} />
      <line x1={0} y1={15} x2={0} y2={h} stroke={theme.line} strokeWidth={2} />
      {n <= 16 ? (
        chart.values.map((v, i) => {
          const local = clamp01((progress - (i / n) * 0.5) * 2)
          const bh = ((v - min) / range) * (h - 30) * local
          const x = (i + 0.5) * (w / n) - barW / 2
          return (
            <g key={i}>
              <rect x={x} y={h - bh} width={barW} height={bh}
                fill={i === maxIdx ? color : `${color}88`} rx={4} />
              {i === maxIdx && local > 0.6 && (
                <text x={x + barW / 2} y={h - bh - 12} textAnchor="middle"
                  fontSize={22} fontWeight={700} fill={color} fontFamily={theme.fontSans}>
                  <CountUp value={v} frame={frame} delay={20} />
                </text>
              )}
            </g>
          )
        })
      ) : (
        <>
          <polyline points={pts.join(' ')} fill="none" stroke={color} strokeWidth={5}
            strokeLinecap="round" strokeLinejoin="round"
            strokeDasharray={4000} strokeDashoffset={4000 * (1 - progress)} />
          <circle
            cx={n === 1 ? w / 2 : w} cy={h - ((chart.values[n - 1] - min) / range) * (h - 30) - 15}
            r={8} fill={color} opacity={progress > 0.9 ? 1 : 0} />
        </>
      )}
      {chart.labels.slice(0, 8).map((label, i) => (
        <text key={i}
          x={n <= 16 ? (i + 0.5) * (w / n) : (i / Math.max(1, chart.labels.length - 1)) * w}
          y={h + 26} textAnchor="middle" fontSize={16} fontFamily={theme.fontSans} fill={theme.inkSoft}>
          {label}
        </text>
      ))}
    </svg>
  )
}

/** 关键词高亮：文字里的【...】做强调。
 *  activeWords 为当前 TTS 正在读的词（实测词边界），命中时下划线瞬间生长——真正音画同步。
 */
function RichText({ text, frame, size = 30, color, activeWords = [], T }: {
  text: string; frame: number; size?: number; color?: string; activeWords?: string[]; T: typeof theme
}) {
  const bodyColor = color ?? T.inkSoft
  const parts = text.split(/([【】])/)
  let keyIdx = 0
  return (
    <div style={{ fontSize: size, color: bodyColor, fontFamily: T.fontSerif, lineHeight: 1.9 }}>
      {parts.map((part, i) => {
        if (part === '【') { keyIdx++; return null }
        if (part === '】') return null
        const isKey = i > 0 && parts[i - 1] === '【'
        if (!isKey) return <React.Fragment key={i}>{part}</React.Fragment>
        // 优先用词边界命中；没有词数据时退回帧偏移（兼容旧脚本）
        const hitByVoice = activeWords.some((w) => part.includes(w) || w.includes(part))
        const p = hitByVoice ? 1 : clamp01(interpolate(frame, [16 + keyIdx * 6, 30 + keyIdx * 6], [0, 1], {
          extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
        }))
        return (
          <span key={i} style={{
            color: p > 0 ? T.accent : bodyColor, fontWeight: p > 0 ? 700 : 400,
            background: `linear-gradient(transparent ${75 - p * 62}%, ${T.accent}33 ${75 - p * 62}%)`,
            transform: hitByVoice ? 'translateY(-1px)' : 'none',
            display: 'inline-block',
          }}>{part}</span>
        )
      })}
    </div>
  )
}

/**
 * 双星系统具象动画：真正的立体星球绕质心转动，多普勒红蓝移，
 * 右侧光谱条纹随速度移动 + 径向速度波形实时描绘。
 */
function OrbitScene({ frame, T }: { frame: number; T: typeof theme }) {
  const t = frame / 30
  const cx = 300, cy = 175
  const R = 88
  const omega = 1.5
  const a = omega * t
  const vr = Math.sin(a) // 视向速度

  // 可见红矮星（绕质心）；不可见白矮星伴星（画成半透明虚影）
  const sx = cx + Math.cos(a) * R
  const sy = cy + Math.sin(a) * R * 0.40
  const bx = cx - Math.cos(a) * R * 0.52
  const by = cy - Math.sin(a) * R * 0.21

  const waveX0 = 620, waveW = 500, waveY = 150, waveH = 62
  const drawT = Math.min(t, 8)
  const steps = Math.max(2, Math.floor(drawT * 20))
  const pts = Array.from({ length: steps }, (_, i) => {
    const tt = (i / (steps - 1)) * 8
    return `${waveX0 + (tt / 8) * waveW},${waveY - Math.sin(omega * tt) * waveH}`
  }).join(' ')

  // 光谱条纹：整体随 vr 左右平移（多普勒效应）
  const specShift = vr * 26

  return (
    <div style={{ position: 'relative', width: 1200, height: 310, overflow: 'visible' }}>
      <svg width={1200} height={420} style={{ position: 'absolute', inset: 0, transform: 'scale(0.74)', transformOrigin: 'top left' }}>
        <defs>
          {/* 光谱梯度：红-橙-黄-绿-蓝-紫，模拟恒星光谱 */}
          <linearGradient id="spectrum" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#7A3BFF" />
            <stop offset="20%" stopColor="#3B82F6" />
            <stop offset="42%" stopColor="#5FD3C8" />
            <stop offset="58%" stopColor="#E9D46A" />
            <stop offset="78%" stopColor="#E8794A" />
            <stop offset="100%" stopColor="#C93B3B" />
          </linearGradient>
        </defs>

        {/* 轨道虚线 + 质心 */}
        <ellipse cx={cx} cy={cy} rx={R} ry={R * 0.40} fill="none" stroke={T.line} strokeWidth={1.5} strokeDasharray="4 5" />
        <circle cx={cx} cy={cy} r={4} fill={T.gold} />
        <text x={cx} y={cy + 26} textAnchor="middle" fontSize={12} fill={T.inkSoft} fontFamily={T.fontSans}>质心</text>

        {/* 看不见的伴星：半透明的冷色球体虚影 */}
        <g opacity={0.34}>
          <StarBall x={bx} y={by} r={54} frame={frame} kind="white-dwarf" uid="companion" drama={1.3} />
        </g>
        <text x={bx - 44} y={by + 52} fontSize={12} fill={T.blue} fontFamily={T.fontSans}>看不见的伴星</text>

        {/* 运动拖尾：重算过去 8 帧的位置，画淡出的残影 —— 让“绕转”看得见 */}
        {Array.from({ length: 9 }, (_, i) => {
          const tt = t - i * 0.055
          const tx = cx + Math.cos(omega * tt) * R
          const ty = cy + Math.sin(omega * tt) * R * 0.40
          return <circle key={`trail${i}`} cx={tx} cy={ty} r={54 - i * 4.6}
            fill={T.accent} opacity={(1 - i / 9) * 0.12} />
        })}
        {/* 可见红矮星：立体球体 + 多普勒色移 */}
        <StarBall x={sx} y={sy} r={60} frame={frame} kind="red-dwarf" vr={vr} uid="visible" drama={1.25} />
        <text x={sx} y={sy - 44} textAnchor="middle" fontSize={12} fill={T.ink} fontFamily={T.fontSans}>红矮星</text>

        {/* 视线方向：一条从星球指向右侧望远镜的光束 */}
        <line x1={sx + 34} y1={sy} x2={waveX0 - 20} y2={waveY - vr * waveH}
          stroke={T.blue} strokeWidth={1} strokeDasharray="3 6" opacity={0.55} />
        <text x={cx + 130} y={cy - 14} fontSize={11} fill={T.inkSoft} fontFamily={T.fontSans}>视线 →</text>

        {/* 右侧：光谱仪条纹（多普勒红蓝移） */}
        <rect x={waveX0} y={34} width={waveW} height={18} rx={3} fill="url(#spectrum)" opacity={0.85} />
        {/* 吸收线：随 vr 平移，朝我们蓝移（左）、远离红移（右） */}
        {[0.18, 0.42, 0.66, 0.86].map((p, i) => (
          <line key={i}
            x1={waveX0 + p * waveW + specShift} y1={34}
            x2={waveX0 + p * waveW + specShift} y2={52}
            stroke="#0B1020" strokeWidth={3} opacity={0.75} />
        ))}
        <text x={waveX0} y={30} fontSize={12} fill={T.inkSoft} fontFamily={T.fontSans}>
          恒星光谱 {vr > 0.2 ? '← 蓝移' : vr < -0.2 ? '红移 →' : '静止'}
        </text>

        {/* 径向速度波形 */}
        <line x1={waveX0} y1={waveY} x2={waveX0 + waveW} y2={waveY} stroke={T.line} strokeWidth={1.5} />
        <line x1={waveX0} y1={waveY - waveH - 12} x2={waveX0} y2={waveY + waveH + 12} stroke={T.line} strokeWidth={1.5} />
        <polyline points={pts} fill="none" stroke={T.gold} strokeWidth={3} strokeLinecap="round" />
        <circle cx={waveX0 + (drawT / 8) * waveW} cy={waveY - vr * waveH} r={6} fill={T.accent}
          style={{ filter: `drop-shadow(0 0 8px ${T.accent})` }} />
        <text x={waveX0} y={waveY + waveH + 34} fontSize={12} fill={T.inkSoft} fontFamily={T.fontSans}>径向速度 v(t)</text>
        <text x={waveX0 + waveW - 78} y={waveY - waveH - 20} fontSize={12} fill={T.gold} fontFamily={T.fontSans}>K ≈ 16 km/s</text>
      </svg>
    </div>
  )
}

/** 噪声数据点 + 正弦拟合曲线浮现：从观测反推模型 */
function WaveFitScene({ frame, T }: { frame: number; T: typeof theme }) {
  const t = frame / 30
  const w = 1060, h = 300
  const x0 = 40, y0 = h / 2
  const K = 100, period = 300
  // 固定种子的"观测点"（确定性）
  const pts = Array.from({ length: 26 }, (_, i) => {
    const x = x0 + (i / 25) * (w - 80)
    const jitter = (Math.sin(i * 91.7) * 0.5 + 0.5 - 0.5) * 18
    const y = y0 - Math.sin((x / period) * Math.PI * 2) * K + jitter
    return { x, y, i }
  })
  const reveal = clamp01((frame - 10) / 50)
  const fitProgress = clamp01((frame - 40) / 60)

  return (
    <div style={{ position: 'relative', width: w, height: h * 0.8, overflow: 'visible' }}>
      <svg width={w} height={h} style={{ transform: 'scale(0.8)', transformOrigin: 'top left' }}>
        <line x1={x0} y1={y0} x2={w - 40} y2={y0} stroke={T.line} strokeWidth={1.5} />
        {/* 观测散点逐个出现 */}
        {pts.filter((p) => p.i / pts.length <= reveal).map((p) => (
          <circle key={p.i} cx={p.x} cy={p.y} r={5} fill={T.accent} opacity={0.8} />
        ))}
        {/* 拟合正弦曲线随后生长 */}
        {fitProgress > 0 && Array.from({ length: Math.floor(fitProgress * 160) }, (_, i) => {
          const x = x0 + (i / 160) * (w - 80)
          const y = y0 - Math.sin((x / period) * Math.PI * 2) * K
          return <circle key={`f${i}`} cx={x} cy={y} r={2.2} fill={T.gold} opacity={0.9} />
        })}
        <text x={x0} y={h - 8} fontSize={13} fill={T.inkSoft} fontFamily={T.fontSans}>望远镜观测点</text>
        <text x={w - 150} y={h - 8} fontSize={13} fill={T.gold} fontFamily={T.fontSans}>拟合的正弦波</text>
      </svg>
    </div>
  )
}

/** 振子同步可视化：16 个个体从相位混乱逐渐对齐（本篇的核心数学） */
function OscillatorSync({ frame, accent }: { frame: number; accent: string }) {
  const n = 16
  const width = 920
  const t = frame / 30
  // 耦合强度随时间增强：0 -> 1
  const coupling = clamp01(interpolate(frame, [12, 100], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  }))
  return (
    <div style={{ position: 'relative', width, height: 220, margin: '8px 0' }}>
      {/* 基线与耦合强度标注 */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: 110, height: 1, background: theme.line }} />
      {Array.from({ length: n }, (_, i) => {
        const x = 30 + (i / (n - 1)) * (width - 60)
        // 未耦合时每人自己的频率/相位；耦合后收敛到共同节奏
        const ownFreq = 0.8 + ((i * 7) % 5) * 0.22
        const ownPhase = ((i * 13) % 17) / 17 * Math.PI * 2
        const common = t * 2.2
        // 未耦合：各走各的（自身相位+频率）；完全耦合：收敛到共同节奏
        const phase = (ownPhase + ownFreq * t) * (1 - coupling) + common * coupling
        const y = 110 + Math.sin(phase) * (58 - coupling * 18)
        const hue = coupling > 0.7 ? accent : `${accent}AA`
        return (
          <div key={i} style={{ position: 'absolute', left: x - 9, top: y - 9, width: 18, height: 18 }}>
            {/* 机器人身体 */}
            <div style={{
              width: 18, height: 18, borderRadius: 5, background: hue,
              boxShadow: coupling > 0.7 ? `0 0 14px ${accent}88` : 'none',
              transition: 'none',
            }} />
            {/* 相位指示线（像手臂/朝向） */}
            <div style={{
              position: 'absolute', left: 8, top: 8, width: 14, height: 2,
              background: '#fff', transformOrigin: '0 50%',
              transform: `rotate(${phase * 180 / Math.PI}deg)`,
            }} />
          </div>
        )
      })}
      {/* 同步度进度条 */}
      <div style={{ position: 'absolute', right: 0, bottom: 0, fontFamily: theme.fontSans, fontSize: 13, color: theme.inkSoft }}>
        同步度 {(coupling * 100).toFixed(0)}%
      </div>
      <div style={{ position: 'absolute', right: 0, bottom: 20, width: 160, height: 4, background: theme.line, borderRadius: 2 }}>
        <div style={{ width: `${coupling * 100}%`, height: 4, background: accent, borderRadius: 2 }} />
      </div>
    </div>
  )
}

/**
 * AEB 刹车专属场景：具象汽车 + 前方静止车辆 + 距离标尺。
 * 运动由场景帧驱动，车轮转速随减速变慢；画面只放物体与关键数字，正文交给字幕条。
 */
function BrakeScene({ frame, durationFrames, accent, ink, soft }: {
  frame: number; durationFrames: number; accent: string; ink: string; soft: string
}) {
  const W = 1140
  const H = 400
  const endFrame = Math.max(40, durationFrames * 0.9)
  const p = clamp01((frame - 8) / Math.max(1, endFrame - 8))
  // 轻缓减速：代表帧（中点）仍能看到明显车距与车速，而不是已经停稳
  const eased = Math.pow(p, 1.25)
  const carX = 900 - eased * 660
  const spin = (carX - 900) / 26
  const speed = Math.max(0, Math.round(130 * (1 - eased)))
  const braking = p < 0.9
  const gap = Math.max(12, carX - 176)
  return (
    <div style={{ position: 'relative', width: W, height: H }}>
      <svg width={W} height={H}>
        <defs>
          <linearGradient id="brake-body" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={accent} />
            <stop offset="100%" stopColor="#6B241B" />
          </linearGradient>
          <radialGradient id="brake-halo">
            <stop offset="0%" stopColor={accent} stopOpacity="0.5" />
            <stop offset="100%" stopColor={accent} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* 路面与车道线 */}
        <rect x={0} y={352} width={W} height={5} fill={soft} opacity={0.5} />
        {[220, 440, 660, 880, 1080].map((x, i) => (
          <rect key={i} x={x - eased * 300} y={361} width={92} height={3}
            fill={soft} opacity={0.45} />
        ))}

        {/* 前方静止车辆（障碍目标） */}
        <g transform="translate(52,262)">
          <ellipse cx={62} cy={86} rx={86} ry={20} fill="url(#brake-halo)" />
          <rect x={0} y={30} width={124} height={50} rx={10}
            fill="#4A5568" stroke={soft} strokeWidth={2} />
          <path d="M28 30 L42 8 H82 L96 30 Z" fill="#5C6B7A" stroke={soft} strokeWidth={2} />
          <rect x={44} y={13} width={36} height={15} rx={3} fill="#BFD3DE" opacity={0.75} />
          <circle cx={28} cy={81} r={15} fill="#1C2230" stroke={soft} strokeWidth={2} />
          <circle cx={96} cy={81} r={15} fill="#1C2230" stroke={soft} strokeWidth={2} />
          <text x={62} y={-6} textAnchor="middle" fontSize={14} fill={soft}
            fontFamily={theme.fontSans}>静止目标车</text>
        </g>

        {/* 距离标尺：随车辆靠近实时缩短 */}
        <line x1={176} y1={224} x2={carX} y2={224} stroke={accent} strokeWidth={2.5} />
        <line x1={176} y1={215} x2={176} y2={233} stroke={accent} strokeWidth={2.5} />
        <line x1={carX} y1={215} x2={carX} y2={233} stroke={accent} strokeWidth={2.5} />
        <rect x={Math.min(430, 176 + gap / 2 - 104)} y={194} width={208} height={25} rx={8}
          fill="#FBF7F2" opacity={0.94} />
        <text x={Math.min(430, 176 + gap / 2)} y={212} textAnchor="middle"
          fontSize={15} fill={accent} fontFamily={theme.fontSans}>
          停车距离（示意）
        </text>

        {/* 主车：有体积的车身、车窗、车轮与刹车灯 */}
        <g transform={`translate(${carX},244)`}>
          <ellipse cx={96} cy={104} rx={132} ry={26} fill="url(#brake-halo)" />
          <rect x={0} y={32} width={192} height={58} rx={14}
            fill="url(#brake-body)" stroke={accent} strokeWidth={2.5} />
          <path d="M40 32 L64 4 H128 L158 32 Z" fill={accent} stroke="#6B241B" strokeWidth={2} />
          <rect x={68} y={10} width={52} height={18} rx={4} fill="#DCE8EE" opacity={0.82} />
          <rect x={124} y={10} width={26} height={18} rx={4} fill="#DCE8EE" opacity={0.72} />
          {[42, 150].map((wx, i) => (
            <g key={i} transform={`translate(${wx},91)`}>
              <circle r={20} fill="#1C2230" stroke={soft} strokeWidth={2} />
              <circle r={8} fill="#8C99A6" />
              {[0, 60, 120].map((deg) => (
                <line key={deg} x1={-13} y1={0} x2={13} y2={0}
                  stroke="#C8D2DB" strokeWidth={2} transform={`rotate(${deg + spin})`} />
              ))}
            </g>
          ))}
          <rect x={184} y={46} width={9} height={18} rx={3}
            fill={braking ? '#FF3B30' : '#7A2A22'}
            opacity={braking ? 0.95 : 0.5}
            style={braking ? { filter: 'drop-shadow(0 0 12px #FF3B30)' } : undefined} />
        </g>

        {/* 关键数字：不重复旁白整句，只给两个锚点与实时车速 */}
        <text x={1060} y={64} textAnchor="end" fontSize={19} fill={soft}
          fontFamily={theme.fontSans}>教学示意 · a=8 m/s² · t₀=0.3 s</text>
        <text x={1060} y={112} textAnchor="end" fontSize={48} fontWeight={700}
          fill={accent} fontFamily={theme.fontSans}>{speed} km/h</text>
        <text x={56} y={396} fontSize={15} fill={ink} fontFamily={theme.fontSans}>
          80 km/h → 37.5 m　｜　130 km/h → 92.3 m
        </text>
      </svg>
    </div>
  )
}

/**
 * 足球/泊松专属场景：具象足球（球面渐变+拼块+旋转）飞向立体球门，
 * 旁附比分概率小矩阵与两个 λ 锚点。只放物体与关键数字，正文交给字幕条。
 */
function FootballScene({ frame, durationFrames, accent, ink, soft }: {
  frame: number; durationFrames: number; accent: string; ink: string; soft: string
}) {
  const W = 1140
  const H = 400
  const p = clamp01((frame - 8) / Math.max(1, durationFrames * 0.86 - 8))
  const ease = p * p * (3 - 2 * p)
  const ballX = 210 + ease * 500
  const ballY = 262 - Math.sin(ease * Math.PI) * 78
  const spin = ease * 620
  const hit = p > 0.9
  // 教学示意复算：行=主队进球 0..2，列=客队进球 0..2
  const grid = [
    [8.05, 12.47, 9.67],
    [7.80, 12.10, 9.38],
    [3.79, 5.87, 4.55],
  ]
  const flat = grid.flat()
  const gmax = Math.max(...flat)

  return (
    <div style={{ position: 'relative', width: W, height: H }}>
      <svg width={W} height={H}>
        <defs>
          <radialGradient id="ball-body" cx="34%" cy="28%" r="72%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="58%" stopColor="#E6E9E6" />
            <stop offset="100%" stopColor="#8D9691" />
          </radialGradient>
          <radialGradient id="ball-glow">
            <stop offset="0%" stopColor={accent} stopOpacity="0.42" />
            <stop offset="100%" stopColor={accent} stopOpacity="0" />
          </radialGradient>
          <linearGradient id="pitch" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#E9EFE4" />
            <stop offset="100%" stopColor="#D3DFCD" />
          </linearGradient>
        </defs>

        {/* 草坪与条纹：给具象物体一个可信的场地 */}
        <rect x={0} y={326} width={W} height={H - 326} fill="url(#pitch)" />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <rect key={i} x={i * 150} y={326} width={75} height={H - 326}
            fill="#FFFFFF" opacity={0.22} />
        ))}
        <line x1={0} y1={326} x2={W} y2={326} stroke={soft} strokeWidth={2} opacity={0.55} />

        {/* 射门轨迹：虚线抛物线，随球推进逐段显现 */}
        {Array.from({ length: 26 }, (_, i) => {
          const q = i / 25
          if (q > p) return null
          const x = 210 + q * 500
          const y = 262 - Math.sin(q * Math.PI) * 78
          return <circle key={i} cx={x} cy={y} r={2.4} fill={accent} opacity={0.35 + q * 0.4} />
        })}

        {/* 立体球门：门框 + 球网 + 支撑 */}
        <g transform="translate(756,132)">
          <ellipse cx={158} cy={198} rx={196} ry={26} fill="url(#ball-glow)" />
          <rect x={0} y={0} width={316} height={194} rx={3}
            fill="#FFFFFF" fillOpacity={0.14} stroke={soft} strokeWidth={5} />
          {Array.from({ length: 11 }, (_, i) => (
            <line key={`v${i}`} x1={i * 28.7} y1={3} x2={i * 28.7} y2={192}
              stroke={soft} strokeWidth={1} opacity={0.52} />
          ))}
          {Array.from({ length: 7 }, (_, i) => (
            <line key={`h${i}`} x1={3} y1={i * 28} x2={313} y2={i * 28}
              stroke={soft} strokeWidth={1} opacity={0.52} />
          ))}
          <rect x={-7} y={0} width={14} height={194} rx={3} fill="#FFFFFF" stroke={soft} strokeWidth={2} />
          <rect x={310} y={0} width={14} height={194} rx={3} fill="#FFFFFF" stroke={soft} strokeWidth={2} />
          <line x1={0} y1={0} x2={316} y2={0} stroke="#FFFFFF" strokeWidth={10} />
          <text x={158} y={-12} textAnchor="middle" fontSize={15} fill={soft}
            fontFamily={theme.fontSans}>球门（具象示意）</text>
        </g>

        {/* 足球：球面渐变 + 深色拼块 + 自转，落门瞬间闪光 */}
        <g transform={`translate(${ballX},${ballY})`}>
          <ellipse cx={0} cy={54} rx={42} ry={11} fill={ink} opacity={0.16} />
          <circle r={54} fill="url(#ball-glow)" />
          <g transform={`rotate(${spin})`}>
            <circle r={38} fill="url(#ball-body)" stroke={soft} strokeWidth={1.5} />
            <polygon points="0,-15 14,-5 9,11 -9,11 -14,-5" fill="#37434C" opacity={0.92} />
            <polygon points="-27,-20 -13,-28 -2,-16 -12,-7" fill="#37434C" opacity={0.88} />
            <polygon points="27,-20 13,-28 2,-16 12,-7" fill="#37434C" opacity={0.88} />
            <polygon points="-24,18 -10,9 -1,24 -16,30" fill="#37434C" opacity={0.82} />
            <polygon points="24,18 10,9 1,24 16,30" fill="#37434C" opacity={0.82} />
            <circle cx={-13} cy={-14} r={7} fill="#FFFFFF" opacity={0.42} />
          </g>
          {hit && <circle r={52} fill="none" stroke={accent} strokeWidth={3} opacity={0.75} />}
        </g>

        {/* 概率小矩阵：只放数字，不放与字幕重复的句子 */}
        <g transform="translate(46,214)">
          <text x={0} y={-10} fontSize={13} fill={soft} fontFamily={theme.fontSans}>
            比分概率 · 教学示意（%）
          </text>
          {grid.map((row, i) => row.map((v, j) => {
            const hot = i === 1 && j === 1
            return (
              <g key={`${i}-${j}`} transform={`translate(${j * 72},${i * 30})`}>
                <rect width={66} height={26} rx={4}
                  fill={accent} opacity={0.12 + (v / gmax) * 0.72}
                  stroke={hot ? ink : 'none'} strokeWidth={hot ? 2 : 0} />
                <text x={33} y={18} textAnchor="middle" fontSize={13}
                  fill={hot ? '#FFFFFF' : ink} fontFamily={theme.fontSans}>{v.toFixed(1)}</text>
              </g>
            )
          }))}
          <text x={0} y={108} fontSize={12} fill={soft} fontFamily={theme.fontSans}>
            行=主队　列=客队（0,1,2 球）
          </text>
        </g>

        {/* 两个 λ 锚点：模型参数，不是完整旁白句子 */}
        <text x={1094} y={62} textAnchor="end" fontSize={20} fill={soft} fontFamily={theme.fontSans}>
          λ主 0.97　｜　λ客 1.55
        </text>
        <text x={1094} y={96} textAnchor="end" fontSize={16} fill={accent}
          fontFamily={theme.fontSans}>P(1-1) ≈ 12.1%</text>
      </svg>
    </div>
  )
}

/**
 * 中性氢 21cm / 信噪比专属场景：具象的射电望远镜抛物面天线
 * （碟面径向渐变+网格+馈源+支架，有体积感），旁附噪声中逐渐浮现的信号峰
 * 与 3σ/5σ/6.2σ 阈值标线。只放物体与关键数字，正文交给字幕条。
 */
function SignalScene({ frame, durationFrames, accent, ink, soft }: {
  frame: number; durationFrames: number; accent: string; ink: string; soft: string
}) {
  const W = 1140
  const H = 400
  const p = clamp01((frame - 8) / Math.max(1, durationFrames * 0.86 - 8))
  const ease = p * p * (3 - 2 * p)
  const grow = clamp01((frame - 20) / Math.max(1, durationFrames * 0.7 - 20))
  // 抛物面天线的俯仰：缓慢转向信号来的方向
  const tilt = -8 + ease * 16

  // 噪声序列：确定性伪随机，信号峰在 x≈0.62 处随 grow 长出
  const noise = Array.from({ length: 90 }, (_, i) => {
    const x = i / 89
    const r = keyedRandom('signal-noise', `i${i}`) * 2 - 1
    const jitter = r * 8 + Math.sin(i * 0.7) * 3
    const peak = Math.exp(-Math.pow((x - 0.62) / 0.055, 2)) * 118 * grow
    return { x, y: 188 - jitter - peak }
  })
  const linePts = noise.map((v) => `${(v.x * 560).toFixed(1)},${v.y.toFixed(1)}`).join(' ')
  const peakTopY = 188 - 118 * grow - 11
  const peakX = 0.62 * 560

  return (
    <div style={{ position: 'relative', width: W, height: H }}>
      <svg width={W} height={H}>
        <defs>
          <radialGradient id="dish-face" cx="36%" cy="30%" r="74%">
            <stop offset="0%" stopColor="#E9EEF2" />
            <stop offset="52%" stopColor="#9FB0BE" />
            <stop offset="100%" stopColor="#415463" />
          </radialGradient>
          <radialGradient id="dish-glow">
            <stop offset="0%" stopColor={accent} stopOpacity="0.5" />
            <stop offset="100%" stopColor={accent} stopOpacity="0" />
          </radialGradient>
          <linearGradient id="feed-mast" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#C8D2DB" />
            <stop offset="100%" stopColor="#5A6B78" />
          </linearGradient>
        </defs>

        {/* 具象射电望远镜：抛物面碟 + 径向筋 + 焦点馈源 + 基座 */}
        <g transform="translate(868,172)">
          <ellipse cx={0} cy={24} rx={212} ry={180} fill="url(#dish-glow)" />
          {/* 基座与仰角支架 */}
          <rect x={-34} y={182} width={68} height={118} rx={8}
            fill="url(#feed-mast)" stroke={soft} strokeWidth={2} />
          <rect x={-92} y={296} width={184} height={20} rx={6}
            fill="#4B5A66" stroke={soft} strokeWidth={2} />
          <circle cx={0} cy={184} r={22} fill="#6B7C88" stroke={soft} strokeWidth={2} />
          {/* 碟面：椭圆填色 + 网格同心环 + 径向筋，制造抛物面体积感 */}
          <g transform={`rotate(${tilt})`}>
            <ellipse cx={0} cy={0} rx={196} ry={150}
              fill="url(#dish-face)" stroke={soft} strokeWidth={3} />
            {[0.28, 0.52, 0.74, 0.9].map((k) => (
              <ellipse key={k} cx={0} cy={0} rx={196 * k} ry={150 * k}
                fill="none" stroke="#415463" strokeWidth={1.2} opacity={0.5} />
            ))}
            {Array.from({ length: 12 }, (_, i) => {
              const a = (i / 12) * Math.PI * 2
              return <line key={i} x1={0} y1={0}
                x2={Math.cos(a) * 196} y2={Math.sin(a) * 150}
                stroke="#415463" strokeWidth={1.2} opacity={0.42} />
            })}
            {/* 焦点馈源 + 三脚支撑 */}
            <line x1={-150} y1={120} x2={0} y2={-78} stroke={soft} strokeWidth={3} />
            <line x1={150} y1={120} x2={0} y2={-78} stroke={soft} strokeWidth={3} />
            <line x1={0} y1={150} x2={0} y2={-78} stroke={soft} strokeWidth={2.5} />
            <rect x={-14} y={-96} width={28} height={40} rx={7}
              fill={accent} stroke={soft} strokeWidth={2}
              style={{ filter: `drop-shadow(0 0 12px ${accent})` }} />
            <circle cx={0} cy={-80} r={9} fill="#F4E7D6" opacity={0.9} />
          </g>
          <text x={0} y={340} textAnchor="middle" fontSize={14} fill={soft}
            fontFamily={theme.fontSans}>射电望远镜（具象示意）</text>
        </g>

        {/* 噪声中的信号峰：功率谱示意，随旁白逐渐长出 */}
        <g transform="translate(40,150)">
          <text x={0} y={-18} fontSize={13} fill={soft} fontFamily={theme.fontSans}>
            功率谱 · 噪声里冒出的信号峰（教学示意）
          </text>
          {/* 基线 */}
          <line x1={0} y1={190} x2={580} y2={190} stroke={soft} strokeWidth={1.5} opacity={0.6} />
          {/* 3σ / 5σ 阈值参考线 */}
          {[64, 94].map((y, i) => (
            <g key={i}>
              <line x1={0} y1={y} x2={580} y2={y}
                stroke={soft} strokeWidth={1} strokeDasharray="5 5" opacity={0.4} />
              <text x={584} y={y + 4} fontSize={11} fill={soft}
                fontFamily={theme.fontSans}>{i === 0 ? '3σ' : '5σ'}</text>
            </g>
          ))}
          {/* 噪声 + 信号曲线 */}
          <polyline points={linePts} fill="none" stroke={accent} strokeWidth={2.6}
            strokeLinejoin="round" strokeLinecap="round" />
          {/* 6.2σ 峰顶标注 */}
          {grow > 0.45 && (
            <g>
              <line x1={peakX} y1={peakTopY - 4} x2={peakX} y2={peakTopY - 26}
                stroke={accent} strokeWidth={2} />
              <text x={peakX} y={peakTopY - 34} textAnchor="middle"
                fontSize={22} fontWeight={700} fill={accent}
                fontFamily={theme.fontSans}>6.2σ</text>
            </g>
          )}
        </g>

        {/* 关键数字锚点：移到左上深色背景块，避开天线碟面与底部字幕条，保证可读 */}
        <g transform="translate(40,36)">
          <rect x={-10} y={-16} width={500} height={92} rx={10}
            fill="#0B1020" opacity={0.72} stroke={soft} strokeWidth={1} strokeOpacity={0.3} />
          <text x={0} y={6} fontSize={18} fill="#E8EDF2" fontFamily={theme.fontSans}>
            21 cm · 红移 0.42 · 236 平方度
          </text>
          <text x={0} y={34} fontSize={16} fill={accent} fontFamily={theme.fontSans}>
            p ≈ 2.8×10⁻¹⁰ ｜ 约 35 亿次一遇
          </text>
          <text x={0} y={62} fontSize={13} fill="#C6D0D8" fontFamily={theme.fontSans}>
            四组子集互相关 → 噪声约按 1/√4 收缩（教学示意）
          </text>
        </g>
      </svg>
    </div>
  )
}

/**
 * 连续镜头：同一颗红矮星始终在画面右侧，从特写缓缓拉远，
 * 依次经历「静止 → 径向摆动 → 摆动轨迹化作波形 → 波形上拟合曲线」。
 * 三个天文场景共用它，星球的身份/位置/自转/动作由全局时间统一驱动，
 * 观众不需要在每次场景切换时重新认识画面。
 */
function ContinuityScene({ globalTime, stage, T }: {
  globalTime: number; stage: 'intro' | 'orbit' | 'wavefit'; T: typeof theme
}) {
  // 以全片 73s 为镜头起点（三合星专属区间），所有相位用绝对时间，跨场景不重置
  const T0 = 73.1
  const u = Math.max(0, globalTime - T0)
  const spinTime = globalTime // 自转用全局时间

  // 星球：从特写 r=150 平滑拉到 r=88；位置固定在右侧
  const zoomP = clamp01((u - 3) / 11)
  const starR = 150 - zoomP * 62
  const starX = 780 - zoomP * 80
  const starY = 196

  // 径向摆动：从 u=8s 起逐渐增强（耦合感），星体沿视线（水平）前后摆
  const swing = clamp01((u - 4) / 5)
  const omega = 1.5
  const swingX = Math.sin(omega * u) * swing * 34
  const vr = Math.cos(omega * u) * swing // 速度与位移差 90°

  // 波形坐标：星球正下方，宽度随阶段展开
  const waveX0 = 270, waveW = 700, waveY = 372, waveH = 38
  const waveP = clamp01((u - 5) / 7)
  const steps = Math.max(2, Math.floor(waveP * 100))
  const wavePts = Array.from({ length: steps }, (_, i) => {
    const tt = (i / 99) * 8
    return `${waveX0 + (tt / 8) * waveW},${waveY - Math.sin(omega * tt) * waveH}`
  }).join(' ')

  // 拟合阶段：观测散点 + 拟合曲线
  const fitP = clamp01((u - 14) / 5)
  const obs = Array.from({ length: 22 }, (_, i) => {
    const x = waveX0 + (i / 21) * waveW
    const jitter = Math.sin(i * 91.7) * 11
    return { x, y: waveY - Math.sin((i / 21) * 8 * omega) * waveH + jitter, i }
  })
  const fitSteps = Math.max(2, Math.floor(fitP * 100))
  const fitPts = Array.from({ length: fitSteps }, (_, i) => {
    const x = waveX0 + (i / 99) * waveW
    return `${x},${waveY - Math.sin((i / 99) * 8 * omega) * waveH}`
  }).join(' ')

  // 当前速度点在波形上的位置
  const curX = waveX0 + ((u % 8) / 8) * waveW
  const curY = waveY - Math.sin(omega * (u % 8)) * waveH

  return (
    <div style={{ position: 'relative', width: 1140, height: 500 }}>
      {/* 星云辉光铺底（CSS 渐变，不被 viewBox 裁切） */}
      <div style={{ position: 'absolute', inset: -20,
        background: `radial-gradient(ellipse 38% 58% at 70% 40%, ${T.accent}44, transparent 70%)`,
        pointerEvents: 'none' }} />
      <svg width={1140} height={500}>
        <defs>
          <linearGradient id="cont-spectrum" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#7A3BFF" /><stop offset="22%" stopColor="#3B82F6" />
            <stop offset="48%" stopColor="#5FD3C8" /><stop offset="62%" stopColor="#E9D46A" />
            <stop offset="82%" stopColor="#E8794A" /><stop offset="100%" stopColor="#C93B3B" />
          </linearGradient>
        </defs>

        {/* 远景伴星：始终在同一位置，身份延续 */}
        <g opacity={0.55 + zoomP * 0.3}>
          <StarBall x={170} y={150} r={42} frame={0} globalTime={spinTime}
            kind="white-dwarf" uid="cont-companion" drama={1.4} />
          <text x={170} y={212} textAnchor="middle" fontSize={13} fill={T.blue} fontFamily={T.fontSans}>
            看不见的伴星
          </text>
        </g>

        {/* 引力连线：从伴星拉到主星，随主星摆动而更新端点 */}
        <line x1={212} y1={150} x2={starX + swingX - starR * 0.7} y2={starY}
          stroke={T.blue} strokeWidth={1.2} strokeDasharray="3 9" opacity={0.45} />

        {/* 主星：始终同一颗，位置/大小连续，自转用全局时间 */}
        <StarBall x={starX + swingX} y={starY} r={starR} frame={0} globalTime={spinTime}
          kind="red-dwarf" vr={vr} uid="cont-main" drama={1.3} />

        {/* 摆动标记：从星球指向波形的引导线，建立"波形=这颗星的速度"的因果 */}
        {waveP > 0 && (
          <>
            <line x1={starX + swingX} y1={starY + starR} x2={curX} y2={curY}
              stroke={T.gold} strokeWidth={1} strokeDasharray="2 6" opacity={0.42 * waveP} />
            <text x={starX - 150} y={waveY - 60} fontSize={13} fill={T.gold} fontFamily={T.fontSans}>
              它的速度 →
            </text>
          </>
        )}

        {/* 光谱条：多普勒红蓝移 */}
        {waveP > 0 && (
          <>
            <rect x={waveX0} y={waveY - waveH - 78} width={waveW} height={14} rx={3}
              fill="url(#cont-spectrum)" opacity={0.8 * waveP} />
            {[0.2, 0.45, 0.7, 0.88].map((p, i) => (
              <line key={i} x1={waveX0 + p * waveW + vr * 22} y1={waveY - waveH - 78}
                x2={waveX0 + p * waveW + vr * 22} y2={waveY - waveH - 64}
                stroke="#0B1020" strokeWidth={2.5} opacity={0.7 * waveP} />
            ))}
            <text x={waveX0} y={waveY - waveH - 92} fontSize={12} fill={T.inkSoft} fontFamily={T.fontSans}>
              光谱 {vr > 0.2 ? '← 蓝移' : vr < -0.2 ? '红移 →' : ''}
            </text>
          </>
        )}

        {/* 波形：由星球摆动实时"画"出 */}
        {waveP > 0 && (
          <>
            <line x1={waveX0} y1={waveY} x2={waveX0 + waveW} y2={waveY}
              stroke={T.line} strokeWidth={1} />
            <polyline points={wavePts} fill="none" stroke={T.gold} strokeWidth={2.6}
              strokeLinecap="round" opacity={0.9} />
            <circle cx={curX} cy={curY} r={5} fill={T.accent}
              style={{ filter: `drop-shadow(0 0 7px ${T.accent})` }} />
          </>
        )}

        {/* 拟合阶段：观测点逐个落下，拟合曲线在其上生长 */}
        {fitP > 0 && obs.filter((o) => o.i / 22 <= fitP).map((o) => (
          <circle key={o.i} cx={o.x} cy={o.y} r={4} fill={T.accent} opacity={0.75} />
        ))}
        {fitP > 0 && <polyline points={fitPts} fill="none" stroke="#7FE3C8" strokeWidth={2}
          strokeDasharray="5 4" opacity={fitP} />}
        <text x={waveX0 + waveW + 4} y={waveY + 40} textAnchor="end" fontSize={12}
          fill={T.inkSoft} fontFamily={T.fontSans}>
          {fitP > 0 ? '观测点 + 拟合曲线' : 'v(t)'}
        </text>
      </svg>
    </div>
  )
}

/** 电磁衍射神经网络芯片：具象芯片 + 三层可编程相位板 + 波前穿过（教学示意） */
function DiffractionScene({ frame, durationFrames, accent, ink, soft }: {
  frame: number; durationFrames: number; accent: string; ink: string; soft: string
}) {
  const W = 1140
  const H = 380
  const p = clamp01((frame - 6) / Math.max(1, durationFrames * 0.85 - 6))
  const phase = frame * 0.055
  // 入射波前：正弦曲线随帧推进，表现"波在飞"
  const incoming = (y0: number, amp: number, k: number) =>
    Array.from({ length: 64 }, (_, i) => {
      const x = 12 + (398 - 12) * i / 63
      const y = y0 + Math.sin(i * 0.33 - phase * k) * amp * (0.45 + 0.55 * p)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    }).join(' ')
  // 出射波前：穿过三层后振幅被"整形成"受控波形
  const outgoing = Array.from({ length: 40 }, (_, i) => {
    const x = 580 + (686 - 580) * i / 39
    const y = 212 + Math.sin(i * 0.42 - phase * 1.5) * (11 + 15 * (1 - p))
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')

  return (
    <div style={{ position: 'relative', width: W, height: H }}>
      <svg width={W} height={H}>
        <defs>
          <linearGradient id="chip-body" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#4C5A66" />
            <stop offset="48%" stopColor="#27333E" />
            <stop offset="100%" stopColor="#141D26" />
          </linearGradient>
          <linearGradient id="chip-top" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#8FA2B1" />
            <stop offset="100%" stopColor="#3B4B58" />
          </linearGradient>
          <linearGradient id="plate-face" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#9C3B2E" stopOpacity="0.90" />
            <stop offset="100%" stopColor="#2C6E8F" stopOpacity="0.72" />
          </linearGradient>
          <radialGradient id="chip-glow">
            <stop offset="0%" stopColor={accent} stopOpacity="0.42" />
            <stop offset="100%" stopColor={accent} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* 入射波前 */}
        <g transform="translate(0,0)">
          {[174, 210, 246, 282].map((y, i) => (
            <polyline key={i} points={incoming(y, 15 + i * 2, 1 + i * 0.18)}
              fill="none" stroke="#2C6E8F" strokeWidth={2.4}
              strokeLinecap="round" opacity={0.52 + 0.1 * i} />
          ))}
          <text x={14} y={140} fontSize={13} fill={soft} fontFamily={theme.fontSans}>
            入射波前 x（复振幅向量）
          </text>
        </g>

        {/* 三层可编程相位板：每块板上的点阵就是可训练矩阵的元素 */}
        {[0, 1, 2].map((layer) => (
          <g key={layer} transform={`translate(${400 + layer * 76},128) skewY(-6)`}>
            <rect x={0} y={0} width={34} height={176} rx={5}
              fill="url(#plate-face)" stroke={soft} strokeWidth={1.6} />
            {Array.from({ length: 4 }, (_, col) =>
              Array.from({ length: 9 }, (_, row) => {
                const op = 0.25 + 0.65 * Math.abs(Math.sin(row * 0.7 + col * 0.9 + layer + phase))
                return <circle key={`${col}-${row}`} cx={7 + col * 7} cy={12 + row * 19}
                  r={2.6} fill="#F4E7D6" opacity={op} />
              })
            )}
            <text x={17} y={196} textAnchor="middle" fontSize={12} fill={soft}
              fontFamily={theme.fontSans}>D{layer + 1}</text>
          </g>
        ))}

        {/* 出射波前：穿过板子后被整形成受控波形 */}
        <polyline points={outgoing} fill="none" stroke={accent} strokeWidth={3}
          strokeLinecap="round" />
        <text x={578} y={176} fontSize={13} fill={soft} fontFamily={theme.fontSans}>
          y = P·D₃·D₂·D₁·x
        </text>

        {/* 具象芯片：立体机身 + 引脚 + 矩阵点阵 + 辉光 */}
        <g transform="translate(700,84)">
          <ellipse cx={170} cy={160} rx={230} ry={180} fill="url(#chip-glow)" />
          <rect x={0} y={62} width={300} height={190} rx={14}
            fill="url(#chip-body)" stroke={soft} strokeWidth={2.4} />
          <polygon points={`0,62 56,20 356,20 300,62`}
            fill="url(#chip-top)" stroke={soft} strokeWidth={2} />
          {Array.from({ length: 11 }, (_, i) => (
            <g key={i}>
              <rect x={16 + i * 26} y={252} width={12} height={22} rx={3} fill="#C8D2DB" />
              <rect x={302} y={76 + i * 15} width={20} height={7} rx={2} fill="#C8D2DB" />
            </g>
          ))}
          {Array.from({ length: 5 }, (_, row) =>
            Array.from({ length: 8 }, (_, col) => (
              <rect key={`${row}-${col}`} x={20 + col * 34} y={92 + row * 28}
                width={22} height={18} rx={3}
                fill={accent} opacity={0.18 + 0.62 * Math.abs(Math.sin(col * 0.8 + row * 0.6 + phase * 0.6))} />
            ))
          )}
          <text x={150} y={242} textAnchor="middle" fontSize={18} fill="#F4E7D6"
            fontFamily={theme.fontSans}>26.5 × 16.8 mm²</text>
          <text x={178} y={316} textAnchor="middle" fontSize={13} fill={soft}
            fontFamily={theme.fontSans}>电磁衍射神经网络芯片（具象示意）</text>
        </g>

        {/* 关键数字锚点：统一放左上深色块，避开浅色物体与底部字幕条 */}
        <g transform="translate(24,14)">
          <rect x={-8} y={-12} width={530} height={98} rx={10}
            fill="#0B1020" opacity={0.76} stroke={soft} strokeWidth={1} strokeOpacity={0.3} />
          <text x={4} y={12} fontSize={18} fill="#E8EDF2" fontFamily={theme.fontSans}>
            26.5 × 16.8 mm² ｜ 计算延迟 2.05 ns
          </text>
          <text x={4} y={40} fontSize={16} fill="#F0A78C" fontFamily={theme.fontSans}>
            每瓦每秒约 8.3×10¹¹ 次运算（报道值）
          </text>
          <text x={4} y={68} fontSize={13} fill="#C6D0D8" fontFamily={theme.fontSans}>
            每层相位板 = 一个可训练矩阵（教学示意）
          </text>
        </g>
      </svg>
    </div>
  )
}

/** 单场景渲染（增强版） */
export function SceneView({ scene, branch, category, liveLines, activeWords, visualTheme, globalTime, script }: {
  scene: SceneData; branch: string; category: string; liveLines?: string[];
  activeWords?: string[]; visualTheme?: 'paper' | 'space';
  globalTime?: number; script?: import('./types').VideoScript
}) {
  const frame = useCurrentFrame()
  const enter = useEnter(frame)
  const chartProgress = clamp01(interpolate(frame, [10, 50], [0, 1], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  }))

  const camera = useMemo(() => cameraPath([
    { at: 0, center: [theme.width / 2, theme.height / 2], zoom: scene.kind === 'hook' || scene.kind === 'insight' ? 1.02 : 1, rotation: 0, stop: true },
    { at: 6, center: [theme.width / 2, theme.height / 2], zoom: scene.kind === 'hook' || scene.kind === 'insight' ? 1.07 : 1, rotation: 0, stop: true },
  ]), [scene.kind])
  const cam = camera(frame / 30)
  // 场景开头 0.4 秒的镜头震动，配合音乐 impact（大场景更明显）
  const [shakeX, shakeY] = shake(frame / 30, {
    start: 0, duration: 0.4,
    amplitude: scene.kind === 'formula' || scene.kind === 'insight' ? 7 : 4,
    frequency: 20, seed: `shake-${scene.kind}`,
  })
  const T = themeFor(visualTheme || 'paper')
  const t = frame / 30
  const accent = T.accent

  // 长公式按 \qquad / ,\qquad 拆成多行；每行单独 KaTeX 渲染并按长度自适应字号，
  // 避免 displayMode 单行公式超出 1280px 画幅被截断（实测会溢出右侧）。
  const formulaLines = useMemo(() => {
    if (!scene.formula) return []
    const raw = scene.formula
      .replace(/\\qquad/g, '|SPLIT|')
      .replace(/\\,/g, ' ')
    return raw.split('|SPLIT|').map((s) => s.trim().replace(/^,|,$/g, '').trim()).filter(Boolean)
  }, [scene.formula])

  const formulaHtmls = useMemo(() => formulaLines.map((line) => {
    try {
      return katex.renderToString(line, { displayMode: true, throwOnError: false, strict: 'ignore' })
    } catch { return '' }
  }), [formulaLines])

  // 按"可见字符数"估算字号：去掉 LaTeX 命令名与花括号，避免命令长度误导。
  // 每行独立字号，让短行更大、长行收缩，整体更饱满。
  const visibleLen = (s: string) => s
    .replace(/\\[a-zA-Z]+/g, '')      // \frac \left 等命令
    .replace(/[{}_^]/g, '')           // 排版符号
    .replace(/\s/g, '').length || 1
  const formulaFonts = useMemo(() => formulaLines.map((line) => {
    const n = visibleLen(line)
    return Math.max(24, Math.min(40, Math.floor(900 / n)))
  }), [formulaLines])

  // 场景转场：不同场景用不同入场遮罩，制造"镜头切换"感
  const transition = useMemo(() => {
    const t = frame / 30
    if (scene.kind === 'hook') return iris(theme.width, theme.height, [0.5, 0.5])(unit(t, 0, 0.7)).inStyle
    if (scene.kind === 'formula' || scene.kind === 'steps')
      return gridMask(12, 7, `grid-${scene.kind}`, 'diagonal')(unit(t, 0, 0.75)).inStyle
    return undefined
  }, [frame, scene.kind])

  return (
    <AbsoluteFill style={transition}>
      <AbsoluteFill style={{ transformOrigin: '50% 50%',
        transform: `translate(${shakeX}px, ${shakeY}px) scale(${cam.zoom})` }}>
        <LivingBackdrop kind={scene.kind} frame={frame} accent={accent} T={T} />
      </AbsoluteFill>

      <Header branch={branch} category={category} T={T} />

      {(scene.kind === 'formula' || scene.kind === 'insight') && (
        <LightSweep progress={unit(frame / 30, 0.6, 2.0)} opacity={0.10} angle={-18} color={accent} />
      )}

      <div style={{
        position: 'absolute', top: 110, left: 72, right: 72, bottom: 130,
        display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 28,
        opacity: enter, transform: `translateY(${(1 - enter) * 28}px)`,
      }}>
        {scene.kind === 'hook' && (
          <>
            <div style={{ fontSize: 22, color: accent, letterSpacing: 4, fontFamily: T.fontSans }}>
              一个真实发生的问题
            </div>
            {/* 标题逐字解码入场：错位+模糊 -> 归位清晰，配合开场的 impact */}
            <div style={{ fontFamily: T.fontSerif, fontSize: 58, lineHeight: 1.35,
              fontWeight: 600, color: T.ink, maxWidth: 1000, display: 'flex', flexWrap: 'wrap' }}>
              {Array.from(scene.title).map((ch, i) => {
                const p = clamp01(interpolate(frame, [6 + i * 1.6, 20 + i * 1.6], [0, 1], {
                  extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
                }))
                return (
                  <span key={i} style={{
                    display: 'inline-block',
                    opacity: p,
                    transform: `translateY(${(1 - p) * 22}px) scale(${0.86 + p * 0.14})`,
                    filter: `blur(${(1 - p) * 5}px)`,
                    color: p < 0.6 ? accent : T.ink,
                  }}>{ch}</span>
                )
              })}
            </div>
            {(liveLines || (scene.body ? [scene.body] : [])).map((line, i) => (
              <RichText key={i} text={line} frame={frame - i * 8} size={30} activeWords={activeWords} T={T} />
            ))}
          </>
        )}

        {scene.kind === 'story' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 44, fontWeight: 600, color: T.ink }}>
              {scene.title}
            </div>
            <div style={{ display: 'flex', gap: 48, alignItems: 'center' }}>
              <div style={{ flex: 1 }}>
                {(liveLines || (scene.body ? [scene.body] : [])).map((line, i) => (
                  <RichText key={i} text={line} frame={frame - i * 8} size={29} activeWords={activeWords} T={T} />
                ))}
              </div>
              {scene.chart && <AnimatedChart chart={scene.chart} progress={chartProgress} frame={frame} />}
            </div>
          </>
        )}

        {scene.kind === 'formula' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 42, color: T.ink, fontWeight: 600 }}>
              {scene.title}
            </div>
            <div style={{
              color: accent, background: `${T.paperAlt}E8`, padding: '20px 36px',
              borderRadius: 16, borderLeft: `6px solid ${accent}`,
              boxShadow: '0 12px 40px rgba(80,40,25,0.08)',
              maxWidth: '100%', overflow: 'visible',
            }}>
              {formulaHtmls.map((html, i) => (
                <div key={i} style={{
                  fontSize: formulaFonts[i], lineHeight: 1.15,
                  whiteSpace: 'nowrap', overflow: 'visible',
                  textAlign: 'center',
                }} dangerouslySetInnerHTML={{ __html: html }} />
              ))}
            </div>
            {/* 公式场景不放正文：字幕条已承担讲解，避免卡片变高后与字幕重叠 */}
          </>
        )}

        {scene.kind === 'steps' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 42, color: T.ink, fontWeight: 600 }}>
              {scene.title}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {(scene.items || []).map((item, i) => {
                const itemEnter = spring({ frame: Math.max(0, frame - 12 - i * 18), fps: 30,
                  config: { damping: 20, stiffness: 100 } })
                const lineP = clamp01(interpolate(frame, [12 + i * 18, 30 + i * 18], [0, 1], {
                  extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
                }))
                return (
                  <div key={i} style={{ display: 'flex', gap: 20, alignItems: 'flex-start',
                    opacity: itemEnter, transform: `translateX(${(1 - itemEnter) * 30}px)` }}>
                    <div style={{
                      minWidth: 44, height: 44, borderRadius: '50%', background: accent, color: '#fff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontFamily: T.fontSans, fontSize: 22,
                      boxShadow: `0 0 0 ${lineP * 8}px ${accent}22`,
                    }}>{i + 1}</div>
                    <div style={{ fontFamily: T.fontSerif, fontSize: 29, color: T.ink,
                      lineHeight: 1.7, paddingTop: 4 }}>{item}</div>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {/* 专属场景：振子同步动画——多个个体从相位混乱逐渐对齐，正是本篇讲的数学 */}
        {scene.kind === 'sync' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 44, fontWeight: 600, color: T.ink }}>
              {scene.title}
            </div>
            <OscillatorSync frame={frame} accent={accent} />
          </>
        )}

        {/* 体育/幂律：举重动画，体型与力量的 2/3 次方关系可视化 */}
        {scene.kind === 'lifting' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 42, fontWeight: 600, color: T.ink }}>
              {scene.title}
            </div>
            <LifterScene frame={frame} accent={T.accent} ink={T.ink} soft={T.inkSoft} />
          </>
        )}

        {/* AEB/刹车：具象汽车减速驶向静止目标车，距离标尺随速度缩短 */}
        {scene.kind === 'brake' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 42, fontWeight: 600, color: T.ink,
              marginBottom: 8 }}>
              {scene.title}
            </div>
            <BrakeScene frame={frame} durationFrames={Math.max(60, (scene.end - scene.start) * 30)}
              accent={accent} ink={T.ink} soft={T.inkSoft} />
          </>
        )}

        {/* 足球/泊松：具象足球射向球门 + 概率矩阵，画面只给数字，正文交给字幕 */}
        {scene.kind === 'football' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 42, fontWeight: 600, color: T.ink,
              marginBottom: 8 }}>
              {scene.title}
            </div>
            <FootballScene frame={frame}
              durationFrames={Math.max(60, (scene.end - scene.start) * 30)}
              accent={accent} ink={T.ink} soft={T.inkSoft} />
          </>
        )}

        {/* 中性氢/信噪比：具象射电望远镜 + 噪声中浮现的信号峰，画面只给数字 */}
        {scene.kind === 'signal' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 38, fontWeight: 600, color: T.ink,
              marginBottom: 8 }}>
              {scene.title}
            </div>
            <SignalScene frame={frame}
              durationFrames={Math.max(60, (scene.end - scene.start) * 30)}
              accent={accent} ink={T.ink} soft={T.inkSoft} />
          </>
        )}

        {/* 电磁衍射芯片：具象芯片 + 相位板阵列 + 波前逐层穿过，画面只给数字与示意 */}
        {scene.kind === 'diffraction' && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 38, fontWeight: 600, color: T.ink,
              marginBottom: 8 }}>
              {scene.title}
            </div>
            <DiffractionScene frame={frame}
              durationFrames={Math.max(60, (scene.end - scene.start) * 30)}
              accent={accent} ink={T.ink} soft={T.inkSoft} />
          </>
        )}

        {/* ===== 连续镜头：同一颗星球贯穿三段，身份/位置/自转/动作连续 ===== */}
        {(scene.kind === 'cosmic-intro' || scene.kind === 'orbit' || scene.kind === 'wavefit') && (
          <>
            <div style={{ fontFamily: T.fontSerif, fontSize: 36, fontWeight: 600, color: T.ink,
              marginTop: 16, marginBottom: 2, letterSpacing: 1 }}>
              {scene.title}
            </div>
            <ContinuityScene globalTime={globalTime ?? scene.start + frame / 30}
              stage={scene.kind === 'cosmic-intro' ? 'intro' : scene.kind === 'orbit' ? 'orbit' : 'wavefit'}
              T={T} />
          </>
        )}

        {scene.kind === 'insight' && (
          <div style={{ background: `${accent}12`, padding: '48px 56px', borderRadius: 20,
            borderLeft: `8px solid ${accent}`, boxShadow: '0 16px 48px rgba(80,40,25,0.10)' }}>
            <div style={{ fontSize: 26, color: accent, letterSpacing: 3, fontFamily: T.fontSans,
              marginBottom: 20 }}>一句话记住</div>
            <div style={{ fontFamily: T.fontSerif, fontSize: 42, lineHeight: 1.6, color: T.ink }}>
              {scene.title}
            </div>
          </div>
        )}

        {scene.kind === 'question' && (
          <>
            <div style={{ fontSize: 24, color: accent, letterSpacing: 4, fontFamily: T.fontSans }}>
              轮到你了
            </div>
            <div style={{ fontFamily: T.fontSerif, fontSize: 46, lineHeight: 1.6,
              color: T.ink, maxWidth: 1000 }}>{scene.title}</div>
          </>
        )}

        {scene.kind === 'end' && (
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontFamily: T.fontSerif, fontSize: 52, color: T.ink, marginBottom: 24 }}>
              {scene.title}
            </div>
            <div style={{ fontFamily: T.fontSans, fontSize: 28, color: accent, letterSpacing: 3 }}>
              MathInsight · 让公式成为可探索的世界
            </div>
            <div style={{ fontFamily: T.fontSans, fontSize: 22, color: T.inkSoft, marginTop: 32 }}>
              去平台看完整解读与交互图 →
            </div>
          </div>
        )}
      </div>
    </AbsoluteFill>
  )
}
