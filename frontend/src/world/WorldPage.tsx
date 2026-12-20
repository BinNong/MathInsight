import { Suspense, useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Canvas, useThree } from '@react-three/fiber'
import { useWorldStore } from './store'
import { WORLD_PORTALS } from './lib/destinations'
import Player from './components/Player'
import SkyEnvironment from './components/SkyEnvironment'
import Effects from './components/Effects'
import Islands from './components/Islands'
import SymbolParticles from './components/SymbolParticles'
import Portal from './components/Portal'
import NpcGuide from './components/NpcGuide'
import GradientMountain from './levels/GradientMountain'
import MatrixGate from './levels/MatrixGate'
import ProbabilityRain from './levels/ProbabilityRain'
import { requestBack } from './ui/back'
import Hud from './ui/Hud'
import Intro from './ui/Intro'
import Dialog from './ui/Dialog'
import ModuleOverlay from './ui/ModuleOverlay'
import { WorldErrorBoundary, WorldErrorFallback } from './ui/WorldError'
import './world.css'

function detectWebGLIssue(): string | null {
  if (typeof document === 'undefined') return '当前环境不支持浏览器 3D 渲染。'
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (!gl) {
      return '浏览器未能创建 WebGL 2 场景。请开启硬件加速，或改用支持 WebGL 2 的桌面浏览器。'
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return null
  } catch {
    return '浏览器阻止了 WebGL 2 初始化。请检查浏览器的图形加速与隐私设置。'
  }
}

function WebGLContextGuard({ onLost }: { onLost: () => void }) {
  const gl = useThree((state) => state.gl)

  useEffect(() => {
    const canvas = gl.domElement
    const handleLost = (event: Event) => {
      event.preventDefault()
      onLost()
    }
    canvas.addEventListener('webglcontextlost', handleLost)
    return () => canvas.removeEventListener('webglcontextlost', handleLost)
  }, [gl, onLost])

  return null
}

/** 3D 数学宇宙群岛 —— 第一人称漫游入口页 */
export default function WorldPage() {
  const started = useWorldStore((s) => s.started)
  const overlay = useWorldStore((s) => s.overlay)
  const dialogOpen = useWorldStore((s) => s.dialogOpen)
  const lockControls = useWorldStore((s) => s.lockControls)
  // 只有在最外层（世界）时才允许直接回首页；浮层 / 对话打开时先退回上一层
  const canGoHome = !overlay && !dialogOpen
  const [sceneError, setSceneError] = useState<string | null>(detectWebGLIssue)
  const handleContextLost = useCallback(() => {
    document.exitPointerLock?.()
    setSceneError('WebGL 图形连接已中断。请重新加载世界；若问题持续，请关闭部分占用显存的页面。')
  }, [])

  // 鼠标未锁定且可以游戏时，点击任意处重新锁定
  const handleClick = () => {
    if (started && !sceneError && !overlay && !dialogOpen && !document.pointerLockElement) {
      lockControls?.()
    }
  }

  return (
    <div className="world-root" onClick={handleClick}>
      <Link
        className="world-home-link"
        to="/"
        title={
          canGoHome
            ? '返回首页；游戏中可先按 Esc 释放鼠标'
            : '返回上一步（Esc）回到世界，再返回首页'
        }
        onClick={(event) => {
          event.stopPropagation()
          if (!canGoHome) {
            // 浮层 / 对话打开时不让玩家被直接踢回首页：先退回上一层
            event.preventDefault()
            requestBack()
            return
          }
          document.exitPointerLock?.()
        }}
      >
        {canGoHome ? '← 返回首页' : '← 返回上一步'}
      </Link>
      <WorldErrorBoundary>
        {sceneError ? (
          <WorldErrorFallback message={sceneError} />
        ) : (
          <>
            <Canvas
              shadows
              dpr={[1, 1.75]}
              camera={{ fov: 72, near: 0.1, far: 1200, position: [0, 2.2, 10] }}
              gl={{ antialias: true, powerPreference: 'high-performance' }}
              onCreated={({ gl }) => {
                // 压低曝光：黄昏天空与地面不再被冲成一片死白
                gl.toneMappingExposure = 0.92
              }}
            >
              <WebGLContextGuard onLost={handleContextLost} />
              <color attach="background" args={['#160a26']} />
              <Suspense fallback={null}>
                <SkyEnvironment />
                <Islands />
                <GradientMountain />
                <MatrixGate />
                <ProbabilityRain />
                <SymbolParticles />
                <NpcGuide />
                {/* 传送门：通往现有 2D 交互实验室 */}
                {WORLD_PORTALS.map((portal) => (
                  <Portal
                    key={portal.route}
                    position={portal.position}
                    route={portal.route}
                    title={portal.title}
                    color={portal.color}
                  />
                ))}
              </Suspense>
              <Player />
              <Effects />
            </Canvas>
            <Hud />
            <Intro />
            <Dialog />
            <ModuleOverlay />
          </>
        )}
      </WorldErrorBoundary>
    </div>
  )
}
