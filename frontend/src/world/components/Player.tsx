import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { PointerLockControls } from '@react-three/drei'
import type { PointerLockControls as PointerLockControlsImpl } from 'three-stdlib'
import * as THREE from 'three'
import { heightAt } from '../lib/terrain'
import { resolveObstacles } from '../lib/collision'
import { SPAWN, playerPosition, useWorldStore } from '../store'

const EYE = 1.7 // 视线高度
const GRAVITY = 24
const WALK_SPEED = 6
const SPRINT_SPEED = 10
const JUMP_SPEED = 8.5
const PLAYER_RADIUS = 0.45
const FALL_RESET_Y = -30
const LOOK_SENSITIVITY = 0.0032
const PITCH_LIMIT = 1.25
const LOCK_FAIL_HINT = '鼠标锁定不可用：WASD / 方向键移动，按住画面拖动转视角，靠近后按 E 交互'

const MOVE_KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
} as const

/**
 * 第一人称控制器：WASD / 方向键移动、Shift 冲刺、空格跳跃、地形贴合与坠落重生。
 *
 * 鼠标锁定可用时由 PointerLockControls 控制视角；不可用（预览 iframe / 不支持 Pointer Lock
 * 的环境）时，按住画面拖动也能转动视角，键盘移动与 E 交互不再依赖鼠标锁定。
 */
export default function Player() {
  const controlsRef = useRef<PointerLockControlsImpl>(null)
  const { camera, gl } = useThree()
  const keys = useRef<Record<string, boolean>>({})
  const vy = useRef(0)
  const onGround = useRef(true)
  const yaw = useRef(0)
  const pitch = useRef(0)
  const euler = useRef(new THREE.Euler(0, 0, 0, 'YXZ'))
  const dragging = useRef(false)
  const lastPointer = useRef({ x: 0, y: 0, id: -1 })

  const applyLook = () => {
    euler.current.set(pitch.current, yaw.current, 0, 'YXZ')
    camera.quaternion.setFromEuler(euler.current)
  }

  useEffect(() => {
    camera.position.copy(SPAWN)
    camera.lookAt(0, 1.8, 0)
    playerPosition.copy(SPAWN)
    euler.current.setFromQuaternion(camera.quaternion, 'YXZ')
    yaw.current = euler.current.y
    pitch.current = euler.current.x
  }, [camera])

  useEffect(() => {
    const lock = () => {
      const element = controlsRef.current?.domElement
      const showFallback = () => {
        useWorldStore.getState().setControlHint(LOCK_FAIL_HINT)
      }
      if (!element || typeof element.requestPointerLock !== 'function') {
        showFallback()
        return
      }
      try {
        const request = element.requestPointerLock()
        void Promise.resolve(request).catch(showFallback)
      } catch {
        showFallback()
      }
    }
    useWorldStore.getState().setLockControls(lock)
    return () => {
      if (useWorldStore.getState().lockControls === lock) {
        useWorldStore.getState().setLockControls(null)
      }
    }
  }, [])

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      keys.current[e.code] = true
    }
    const up = (e: KeyboardEvent) => {
      keys.current[e.code] = false
    }
    const clearKeys = () => {
      keys.current = {}
    }
    const handleLockChange = () => {
      if (document.pointerLockElement) {
        useWorldStore.getState().setControlHint(null)
      } else {
        clearKeys()
      }
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', clearKeys)
    document.addEventListener('pointerlockchange', handleLockChange)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', clearKeys)
      document.removeEventListener('pointerlockchange', handleLockChange)
    }
  }, [])

  // 无鼠标锁定时的拖动视角（鼠标与触屏通用）
  useEffect(() => {
    const el = gl.domElement
    const onDown = (e: PointerEvent) => {
      const s = useWorldStore.getState()
      if (!s.started || s.overlay || s.dialogOpen || document.pointerLockElement) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      dragging.current = true
      lastPointer.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
      try {
        el.setPointerCapture(e.pointerId)
      } catch {
        /* 某些环境不支持指针捕获，忽略即可 */
      }
    }
    const onMove = (e: PointerEvent) => {
      if (!dragging.current || e.pointerId !== lastPointer.current.id) return
      const dx = e.clientX - lastPointer.current.x
      const dy = e.clientY - lastPointer.current.y
      lastPointer.current.x = e.clientX
      lastPointer.current.y = e.clientY
      yaw.current -= dx * LOOK_SENSITIVITY
      pitch.current = Math.max(
        -PITCH_LIMIT,
        Math.min(PITCH_LIMIT, pitch.current - dy * LOOK_SENSITIVITY)
      )
      applyLook()
    }
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== lastPointer.current.id) return
      dragging.current = false
      lastPointer.current.id = -1
    }
    el.addEventListener('pointerdown', onDown)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    // applyLook 只读写 ref 与 camera，重新创建监听没有必要
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl])

  // 开发/测试用调试句柄（与 2D 世界 window.__world2d 对应）
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const win = window as unknown as { __world3d?: unknown }
    win.__world3d = {
      playerPos: () => ({ x: playerPosition.x, y: playerPosition.y, z: playerPosition.z }),
      teleport: (x: number, z: number, yaw = 0) =>
        useWorldStore.getState().requestTeleport({ x, z, yaw }),
    }
    return () => {
      if (win.__world3d) delete win.__world3d
    }
  }, [])

  // 浮层 / 对话框打开时释放鼠标并停止拖动，便于点击
  useEffect(() => {
    return useWorldStore.subscribe((next, prev) => {
      if (next.overlay === prev.overlay && next.dialogOpen === prev.dialogOpen) return
      if (next.overlay || next.dialogOpen) {
        keys.current = {}
        dragging.current = false
        document.exitPointerLock?.()
      }
    })
  }, [])

  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05)
    const p = playerPosition
    const state = useWorldStore.getState()

    // 传送请求：开场选目的地 / 群岛导航一键前往
    const target = state.consumeTeleport()
    if (target) {
      p.x = target.x
      p.z = target.z
      const ground = heightAt(target.x, target.z)
      p.y = (ground === null ? 0 : ground) + EYE + 0.05
      vy.current = 0
      onGround.current = true
      if (typeof target.yaw === 'number') {
        yaw.current = target.yaw
        pitch.current = 0
        applyLook()
      }
      camera.position.copy(p)
    }

    const active = state.started && !state.overlay && !state.dialogOpen
    const locked = document.pointerLockElement != null

    if (locked) {
      // 鼠标锁定时由 PointerLockControls 转动视角；同步角度给拖动回退使用
      euler.current.setFromQuaternion(camera.quaternion, 'YXZ')
      yaw.current = euler.current.y
      pitch.current = euler.current.x
    }

    if (active) {
      const k = keys.current
      const axis = (codes: readonly string[]) => (codes.some((code) => k[code]) ? 1 : 0)
      const fwd = axis(MOVE_KEYS.forward) - axis(MOVE_KEYS.back)
      const strafe = axis(MOVE_KEYS.right) - axis(MOVE_KEYS.left)
      const speed = k['ShiftLeft'] || k['ShiftRight'] ? SPRINT_SPEED : WALK_SPEED

      const dir = new THREE.Vector3()
      camera.getWorldDirection(dir)
      dir.y = 0
      dir.normalize()
      const right = new THREE.Vector3().crossVectors(dir, THREE.Object3D.DEFAULT_UP)
      const move = new THREE.Vector3().addScaledVector(dir, fwd).addScaledVector(right, strafe)
      if (move.lengthSq() > 0) {
        move.normalize().multiplyScalar(speed * dt)
        const [nx, nz] = resolveObstacles(p.x + move.x, p.z + move.z, PLAYER_RADIUS)
        p.x = nx
        p.z = nz
      }
      if (onGround.current && k['Space']) {
        vy.current = JUMP_SPEED
        onGround.current = false
      }
    }

    // 重力与地形贴合
    vy.current -= GRAVITY * dt
    let ny = p.y + vy.current * dt
    const ground = heightAt(p.x, p.z)
    const floorY = ground === null ? -Infinity : ground + EYE
    if (ny <= floorY) {
      ny = floorY
      vy.current = 0
      onGround.current = true
    } else {
      onGround.current = false
    }
    p.y = ny

    // 坠落出世界：重生
    if (p.y < FALL_RESET_Y) {
      p.copy(SPAWN)
      vy.current = 0
    }

    camera.position.copy(p)
  })

  return <PointerLockControls ref={controlsRef} makeDefault />
}
