/**
 * 2D 世界主循环：输入、移动碰撞、相机、y 排序渲染、交互检测、战斗集成、室内外场景切换。
 * 世界空间 = 源像素（1 瓦片 = 16 世界像素），屏幕按自适应 viewScale 放大。
 */
import { getWorld, type DoorDef, type WorldData, type WorldObject } from '../data/world'
import { getInterior } from '../data/interiors'
import { getDungeon } from '../data/dungeon'
import { HALLS, type HallId } from '../data/questions'
import { useWorld2DStore, useMasteryStore, type GuideTarget, type InteractButton } from '../store'
import { useEasyStore } from '../settings'
import { TILE_SRC, prerenderGround, drawWaterRipples, buildMinimap } from './ground'
import { loadAssets } from './assets'
import {
  heroFrame,
  heroActionFrame,
  actionDuration,
  npcFrame,
  type Dir,
  type MoveState,
  type HeroAction,
} from './sprites'
import { Particles } from './particles'
import { Combat } from './combat'
import { Trial, type TrialPhase } from './trial'
import { setRuntime, getRuntime } from './runtime'

const WALK_SPEED = 5.2 // 瓦片/秒
const RUN_SPEED = 8.4
const INTERACT_PORTAL = 1.5 // 瓦片
const INTERACT_DOOR = 1.7

/** 场景：小镇 outdoor、某个修炼馆、或微积分秘境 */
type SceneId = 'outdoor' | HallId | 'dungeon'

export interface GameHandle {
  stop: () => void
  /** 调试/测试用传送（瓦片坐标） */
  teleport: (x: number, y: number) => void
  /** 调试/测试：存活怪物位置 */
  mobPositions: () => { x: number; y: number; kind: string; hp: number }[]
  /** 调试/测试：灵感拉满 */
  fillMp: () => void
  /** 调试/测试：当前场景 */
  scene: () => string
  /** 调试/测试：当前缩放与可见瓦片范围 */
  viewInfo: () => { scale: number; cols: number; rows: number }
  /** 调试/测试：玩家当前坐标（瓦片） */
  playerPos: () => { x: number; y: number }
  /** 调试/测试：自动寻路目标与目标点 */
  autoTarget: () => { x: number; y: number } | null
  /** 调试/测试：手动触发寻路 */
  walkTo: (x: number, y: number) => void
  enterDungeon: () => void
  leaveDungeon: () => void
  startTrial: () => void
  clearWave: () => void
  damagePlayer: (amount: number) => void
  killPlayer: () => void
  trial: () => { active: boolean; wave: number; phase: TrialPhase; best: number }
}

interface Interactable {
  kind: 'npc' | 'portal' | 'door'
  index: number
  dist: number
  /** 经典模式提示（按 E …） */
  prompt: string
  /** 轻松模式提示（不用记按键） */
  hint: string
  /** HUD 大号按钮文案 */
  action: string
}

/** 自动寻路目标（点地行走 / 引导按钮） */
interface AutoTarget {
  x: number
  y: number
  /** 到达后自动执行交互 */
  interact: boolean
}

/** 玩家动作状态：移动三态 + 战斗动作 */
type PlayerState = MoveState | HeroAction

export async function startGame(canvas: HTMLCanvasElement): Promise<GameHandle> {
  const ctx = canvas.getContext('2d')!
  const assets = await loadAssets()

  // ---- 场景状态（world 随场景切换） ----
  let scene: SceneId = 'outdoor'
  let world: WorldData = getWorld()
  let groundCanvas = prerenderGround(assets, world)
  let particles = new Particles(world)
  let minimap = buildMinimap(world)
  useWorld2DStore.getState().setScene('outdoor')

  const isSolid = (tx: number, ty: number) => {
    if (tx < 0 || ty < 0 || tx >= world.width || ty >= world.height) return true
    return world.solid[ty * world.width + tx] === 1
  }

  // ---- 玩家状态（瓦片单位，pos 为脚底中心）----
  const player = {
    x: world.spawn.x,
    y: world.spawn.y,
    dir: 'down' as Dir,
    state: 'idle' as PlayerState,
    animT: 0,
  }
  let playerFlash = 0 // 受击红闪

  // ---- 点地行走 / 自动寻路 ----
  let autoTarget: AutoTarget | null = null
  let autoPath: { x: number; y: number }[] = []
  let autoStuck = 0

  // ---- 战斗系统 ----
  const combat = new Combat(assets, world, {
    isSolid,
    damagePlayer: () => {
      if (player.state === 'death') return
      playerFlash = 0.4
      if (combat.hp <= 0) {
        player.state = 'death'
      } else {
        player.state = 'hit'
      }
      player.animT = 0
    },
    onQuiz: (q, resolve) => {
      useWorld2DStore.getState().setQuiz({ ...q, kind: 'ult', resolve })
    },
    syncHud: (snap) => {
      useWorld2DStore.getState().setCombatHud(snap)
    },
  })

  const trial = new Trial({
    combat,
    onQuiz: (q, resolve) => {
      useWorld2DStore.getState().setQuiz({ ...q, kind: 'trial', resolve })
    },
    setStatus: (status) => useWorld2DStore.getState().setTrialStatus(status),
    setObjective: (objective) => useWorld2DStore.getState().setObjective(objective),
    recordBest: (wave) => useMasteryStore.getState().recordTrialBest(wave),
  })
  let handledTrialRequest = useWorld2DStore.getState().trialStartRequest

  /** 当前是否可移动 */
  const canMove = () => {
    const s = useWorld2DStore.getState()
    return (
      s.started &&
      !s.overlay &&
      !s.dialogNpc &&
      !s.quiz &&
      !s.training &&
      !s.codex &&
      player.state !== 'slice' &&
      player.state !== 'hit' &&
      player.state !== 'death'
    )
  }

  /** 当前是否可施放技能（受击/挥剑不打断施法） */
  const canCast = () => {
    const s = useWorld2DStore.getState()
    return (
      s.started &&
      !s.overlay &&
      !s.dialogNpc &&
      !s.quiz &&
      !s.training &&
      !s.codex &&
      player.state !== 'death'
    )
  }

  /**
   * 场景切换：重算地面/粒子/怪物。
   * 关键：玩家回到「进来时的那扇门」的位置，而不是地图出生点。
   */
  let snapCam = false
  /** 每个场景的返回位置：离开该场景时玩家站在哪里，回来就回到那里（门口） */
  const entryPos: Partial<Record<SceneId, { x: number; y: number }>> = {}
  /** 已进入过的修炼馆 / 已完成修炼的修炼馆（用于「下一步」引导） */
  const visitedHalls = new Set<HallId>()
  const trainedHalls = new Set<HallId>()
  let visitedMentor = false
  const switchScene = (target: SceneId) => {
    const s = useWorld2DStore.getState()
    trial.stop()
    s.setTrialStatus(null)
    handledTrialRequest = s.trialStartRequest
    // 记住当前场景里玩家所站的位置（门口），下次回到该场景时原样还原
    if (scene !== target) entryPos[scene] = { x: player.x, y: player.y }
    scene = target
    world =
      target === 'outdoor' ? getWorld() : target === 'dungeon' ? getDungeon() : getInterior(target)
    groundCanvas = prerenderGround(assets, world)
    particles = new Particles(world)
    minimap = buildMinimap(world)
    combat.setWorld(world, target !== 'dungeon')
    // 回到该场景时站在「进来时的门口」；没有记录（首次进入）才用出生点
    const back = entryPos[target]
    player.x = back ? back.x : world.spawn.x
    player.y = back ? back.y : world.spawn.y
    player.state = 'idle'
    player.animT = 0
    player.dir = 'down'
    autoTarget = null
    autoPath = []
    if (target !== 'outdoor' && target !== 'dungeon') visitedHalls.add(target)
    s.setScene(target)
    snapCam = true
    s.setObjective(
      target === 'outdoor'
        ? '探索微积分大陆：拜访导师、进屋答题修炼，当心森林里的混沌兽'
        : target === 'dungeon'
          ? '与秘境守关人对话开始试炼；每波清场后答题恢复，到门口按 E 返回小镇'
          : `在「${HALLS[target].name}」与${HALLS[target].mentorName}对话开始修炼；到门口按 E 返回小镇`
    )
    s.setPrompt(null)
  }

  const trySlash = () => {
    if (!canCast()) return
    if (!combat.trySlash(player)) return
    player.state = 'slice'
    player.animT = 0
  }

  // ---- 输入 ----
  const keys = new Set<string>()
  const onKeyDown = (e: KeyboardEvent) => {
    const s = useWorld2DStore.getState()
    if (e.code === 'Tab') {
      e.preventDefault()
      if (s.started && !s.overlay && !s.dialogNpc && !s.quiz && !s.training) s.setCodex(!s.codex)
      return
    }
    if (
      e.code === 'KeyE' &&
      s.started &&
      !s.overlay &&
      !s.dialogNpc &&
      !s.quiz &&
      !s.training &&
      !s.codex
    ) {
      tryInteract()
    }
    if (canCast()) {
      if (e.code === 'KeyJ') trySlash()
      if (e.code === 'KeyK') combat.castIntegral(player)
      if (e.code === 'KeyL') combat.castMatrix(player)
      if (e.code === 'KeyU') combat.castUlt(player)
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault()
    }
    keys.add(e.code)
  }
  const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code)
  const onBlur = () => keys.clear()
  const onMouseDown = (e: MouseEvent) => {
    if (e.target !== canvas) return
    // 右键 = 挥剑（保留老玩家的鼠标战斗）
    if (e.button === 2) {
      trySlash()
      return
    }
    if (e.button !== 0 || !canMove()) return
    // 左键点地面 = 角色自动走过去（键盘移动照旧）
    const rect = canvas.getBoundingClientRect()
    const sx = (e.clientX - rect.left) / viewScale + cam.x
    const sy = (e.clientY - rect.top) / viewScale + cam.y
    startWalkTo(sx / TILE_SRC, sy / TILE_SRC, false)
  }
  const onContextMenu = (e: Event) => {
    if (e.target === canvas) e.preventDefault()
  }
  const onLeaveHall = () => {
    if (scene !== 'outdoor') switchScene('outdoor')
  }
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  window.addEventListener('mousedown', onMouseDown)
  window.addEventListener('contextmenu', onContextMenu)
  window.addEventListener('mathinsight:leave-hall', onLeaveHall)

  // ---- 画布尺寸与自适应缩放 ----
  // 桌面端目标看到约 36×22 格、窄屏约 14 格宽：地图更开阔，树冠也不会再遮住整屏
  let viewScale = 2.5
  const resize = () => {
    const cw = Math.max(1, canvas.clientWidth)
    const ch = Math.max(1, canvas.clientHeight)
    canvas.width = cw
    canvas.height = ch
    ctx.imageSmoothingEnabled = false
    const targetCols = cw < 700 ? 14 : 36
    const targetRows = ch < 520 ? 13 : 22
    const raw = Math.min(cw / (TILE_SRC * targetCols), ch / (TILE_SRC * targetRows))
    viewScale = Math.round(Math.min(2.75, Math.max(1.5, raw)) * 4) / 4
    snapCam = true
  }
  resize()
  window.addEventListener('resize', resize)

  const cam = { x: 0, y: 0 } // 源像素

  /** AABB（以脚底为中心）与固体瓦片碰撞 */
  const collides = (x: number, y: number) => {
    const hw = 0.24
    const hh = 0.16
    const x0 = Math.floor(x - hw)
    const x1 = Math.floor(x + hw)
    const y0 = Math.floor(y - hh)
    const y1 = Math.floor(y + hh)
    for (let ty = y0; ty <= y1; ty++)
      for (let tx = x0; tx <= x1; tx++) if (isSolid(tx, ty)) return true
    return false
  }

  /** BFS 寻路：返回可通行的瓦片路径（起点/终点为瓦片坐标）；走不通返回 null */
  const findPath = (
    fromX: number,
    fromY: number,
    toX: number,
    toY: number
  ): { x: number; y: number }[] | null => {
    const w = world.width
    const h = world.height
    const sx = Math.floor(fromX)
    const sy = Math.floor(fromY)
    const gx = Math.floor(toX)
    const gy = Math.floor(toY)
    if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null
    if (gx < 0 || gy < 0 || gx >= w || gy >= h) return null
    if (sx === gx && sy === gy) return [{ x: toX, y: toY }]
    const prev = new Int32Array(w * h).fill(-1)
    const seen = new Uint8Array(w * h)
    const queue: number[] = [sy * w + sx]
    seen[sy * w + sx] = 1
    const goal = gy * w + gx
    let head = 0
    while (head < queue.length) {
      const cur = queue[head++]
      if (cur === goal) break
      const cx = cur % w
      const cy = (cur - cx) / w
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = cx + dx
        const ny = cy + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        const ni = ny * w + nx
        if (seen[ni] || isSolid(nx, ny)) continue
        seen[ni] = 1
        prev[ni] = cur
        queue.push(ni)
      }
    }
    if (!seen[goal]) return null
    const path: { x: number; y: number }[] = []
    let cur = goal
    while (cur !== sy * w + sx) {
      const cx = cur % w
      const cy = (cur - cx) / w
      path.push({ x: cx + 0.5, y: cy + 0.5 })
      cur = prev[cur]
      if (cur < 0) return null
    }
    path.reverse()
    path.push({ x: toX, y: toY })
    return path
  }

  /** 找到离目标最近的可站立瓦片（点地行走 / 引导按钮的目标修正） */
  const findWalkable = (x: number, y: number): { x: number; y: number } | null => {
    const tx = Math.floor(x)
    const ty = Math.floor(y)
    if (!isSolid(tx, ty)) return { x: tx + 0.5, y: ty + 0.5 }
    for (let r = 1; r <= 6; r++) {
      let best: { x: number; y: number } | null = null
      let bestD = Infinity
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue
          const nx = tx + dx
          const ny = ty + dy
          if (isSolid(nx, ny)) continue
          const d = Math.hypot(nx + 0.5 - x, ny + 0.5 - y)
          if (d < bestD) {
            bestD = d
            best = { x: nx + 0.5, y: ny + 0.5 }
          }
        }
      }
      if (best) return best
    }
    return null
  }

  /** 朝目标走一步（沿 BFS 路径，附带简单绕行）；返回 false 表示到达或被彻底挡住 */
  const autoStep = (dt: number): boolean => {
    if (!autoTarget) return false
    const wp = autoPath.length > 0 ? autoPath[0] : autoTarget
    const dx = wp.x - player.x
    const dy = wp.y - player.y
    if (Math.hypot(dx, dy) < 0.34) {
      if (autoPath.length > 0) {
        autoPath.shift()
        return true
      }
      const wantInteract = autoTarget.interact
      autoTarget = null
      autoStuck = 0
      if (wantInteract) tryInteract()
      return false
    }
    const base = Math.atan2(dy, dx)
    const step = WALK_SPEED * dt
    for (const off of [0, 0.45, -0.45, 0.9, -0.9, 1.4, -1.4, 2.1, -2.1, Math.PI]) {
      const a = base + off
      // 前方 0.7 格是墙就换方向（简单绕行）
      if (collides(player.x + Math.cos(a) * 0.7, player.y + Math.sin(a) * 0.7)) continue
      const vx = Math.cos(a) * step
      const vy = Math.sin(a) * step
      let moved = false
      if (!collides(player.x + vx, player.y)) {
        player.x += vx
        moved = true
      }
      if (!collides(player.x, player.y + vy)) {
        player.y += vy
        moved = true
      }
      if (!moved) continue
      if (Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)))
        player.dir = Math.cos(a) > 0 ? 'right' : 'left'
      else player.dir = Math.sin(a) > 0 ? 'down' : 'up'
      return true
    }
    return false
  }

  /** 开始自动寻路：先 BFS 找路，再沿路径走过去 */
  const startWalkTo = (x: number, y: number, interact = false) => {
    const goal = findWalkable(x, y)
    if (!goal) return
    const path = findPath(player.x, player.y, goal.x, goal.y)
    autoPath = path ?? []
    autoTarget = { x: goal.x, y: goal.y, interact }
    autoStuck = 0
  }

  const nearestInteractable = (): Interactable | null => {
    let best: Interactable | null = null
    world.npcs.forEach((n, i) => {
      if (n.noInteract) return
      const d = Math.hypot(player.x - (n.tx + 0.5), player.y - (n.ty + 0.7))
      const range = n.interactDist ?? 1.6
      if (d < range && (!best || d < best.dist)) {
        best = {
          kind: 'npc',
          index: i,
          dist: d,
          prompt: `按 E 与「${n.name}」对话`,
          hint: `「${n.name}」就在旁边 · 点下面的大按钮`,
          action: `与「${n.name}」对话`,
        }
      }
    })
    world.portals.forEach((p, i) => {
      const d = Math.hypot(player.x - (p.tx + 0.5), player.y - (p.ty + 0.5))
      if (d < INTERACT_PORTAL && (!best || d < best.dist)) {
        best = {
          kind: 'portal',
          index: i,
          dist: d,
          prompt: `按 E 进入「${p.title}」`,
          hint: `「${p.title}」就在旁边 · 点下面的大按钮`,
          action: `进入「${p.title}」`,
        }
      }
    })
    world.doors.forEach((d2, i) => {
      const d = Math.hypot(player.x - (d2.tx + 0.5), player.y - (d2.ty + 0.5))
      if (d < INTERACT_DOOR && (!best || d < best.dist)) {
        const prompt = d2.target === 'outdoor' ? `按 E ${d2.title}` : `按 E 进入「${d2.title}」修炼`
        const action = d2.target === 'outdoor' ? d2.title : `进入「${d2.title}」修炼`
        best = {
          kind: 'door',
          index: i,
          dist: d,
          prompt,
          hint: `「${d2.title}」就在旁边 · 点下面的大按钮`,
          action,
        }
      }
    })
    return best
  }

  const tryInteract = () => {
    const it = nearestInteractable()
    if (!it) return
    const s = useWorld2DStore.getState()
    autoTarget = null
    autoPath = []
    if (it.kind === 'npc') {
      const npc = world.npcs[it.index]
      if (scene === 'outdoor') visitedMentor = true
      s.setDialogNpc(npc.id)
    } else if (it.kind === 'portal')
      s.openOverlay({ route: world.portals[it.index].route, title: world.portals[it.index].title })
    else {
      const door: DoorDef = world.doors[it.index]
      switchScene(door.target === 'outdoor' ? 'outdoor' : door.target)
    }
  }

  // ---- 「下一步该做什么」引导 ----
  const computeGuide = (): GuideTarget | null => {
    if (scene === 'dungeon') {
      const d = world.doors[0]
      return d ? { label: '带我去秘境出口', x: d.tx + 0.5, y: d.ty + 0.8 } : null
    }
    if (scene === 'outdoor') {
      if (visitedHalls.size === 0) {
        const door = world.doors.find((x) => x.target === 'limit')
        return door ? { label: '带我去极限酒馆', x: door.tx + 0.5, y: door.ty + 0.7 } : null
      }
      if (!visitedMentor) {
        const npc = world.npcs.find((n) => n.id === 'shuling')
        return npc ? { label: '带我去拜访数灵导师', x: npc.tx + 0.5, y: npc.ty + 1.2 } : null
      }
      const gate = world.doors.find((x) => x.target === 'dungeon')
      return gate ? { label: '带我去微积分秘境', x: gate.tx + 0.5, y: gate.ty + 0.7 } : null
    }
    const hall = scene
    const npc = world.npcs[0]
    if (!trainedHalls.has(hall) && npc)
      return { label: `带我去${npc.name}`, x: npc.tx + 0.5, y: npc.ty + 1.2 }
    const d = world.doors[0]
    return d ? { label: '带我回小镇门口', x: d.tx + 0.5, y: d.ty + 0.8 } : null
  }

  const sameGuide = (a: GuideTarget | null, b: GuideTarget | null) =>
    a === b || (!!a && !!b && a.label === b.label && a.x === b.x && a.y === b.y)

  const sameInteract = (a: InteractButton | null, b: InteractButton | null) =>
    a === b || (!!a && !!b && a.label === b.label && a.kind === b.kind)

  // ---- 更新 ----
  const update = (dt: number) => {
    const s = useWorld2DStore.getState()
    const active = s.started && !s.overlay && !s.dialogNpc && !s.quiz && !s.training && !s.codex
    if (s.trialStartRequest !== handledTrialRequest) {
      handledTrialRequest = s.trialStartRequest
      if (scene === 'dungeon') trial.start()
    }
    playerFlash = Math.max(0, playerFlash - dt)

    // 修炼结算奖励（Training UI 提交，这里应用到战斗状态）
    if (s.trainingReward) {
      combat.grantReward(s.trainingReward)
      s.setTrainingReward(null)
      if (scene !== 'outdoor' && scene !== 'dungeon') trainedHalls.add(scene)
    }
    // 熟练/精通奖励的生命与灵感上限（持久化 → 战斗，幂等同步）
    combat.setMaxMpBonus(useMasteryStore.getState().maxMpBonus)
    combat.setMaxHpBonus(useMasteryStore.getState().maxHpBonus)

    // 战斗动作状态机（动作期间锁定移动）
    if (player.state === 'slice' || player.state === 'hit' || player.state === 'death') {
      player.animT += dt
      const dur = actionDuration(player.state)
      if (player.state === 'death') {
        if (player.animT >= dur + 0.9) {
          // 复活：回到「进来时的那扇门」，没有记录才用出生点
          const back = entryPos[scene]
          player.x = back ? back.x : world.spawn.x
          player.y = back ? back.y : world.spawn.y
          player.state = 'idle'
          player.animT = 0
          player.dir = 'down'
          if (scene === 'dungeon') {
            trial.stop()
            combat.setWorld(world, false)
          }
          combat.respawn()
          s.setObjective(
            scene === 'outdoor'
              ? '探索微积分大陆：拜访导师、进屋答题修炼，当心森林里的混沌兽'
              : scene === 'dungeon'
                ? '本次试炼已结束。与守关人对话可重新开始，或到门口返回小镇'
                : `在「${HALLS[scene].name}」与${HALLS[scene].mentorName}对话开始修炼；到门口按 E 返回小镇`
          )
        }
      } else if (player.animT >= dur) {
        player.state = 'idle'
        player.animT = 0
      }
    }

    let dx = 0
    let dy = 0
    if (canMove()) {
      if (keys.has('KeyW') || keys.has('ArrowUp')) dy -= 1
      if (keys.has('KeyS') || keys.has('ArrowDown')) dy += 1
      if (keys.has('KeyA') || keys.has('ArrowLeft')) dx -= 1
      if (keys.has('KeyD') || keys.has('ArrowRight')) dx += 1
      // 键盘优先：手动移动时取消自动寻路
      if (dx !== 0 || dy !== 0) autoTarget = null
    }
    const moving = dx !== 0 || dy !== 0
    if (moving) {
      const len = Math.hypot(dx, dy)
      const running = keys.has('ShiftLeft') || keys.has('ShiftRight')
      const speed = running ? RUN_SPEED : WALK_SPEED
      const vx = (dx / len) * speed * dt
      const vy = (dy / len) * speed * dt
      if (!collides(player.x + vx, player.y)) player.x += vx
      if (!collides(player.x, player.y + vy)) player.y += vy
      if (Math.abs(dx) > Math.abs(dy)) player.dir = dx > 0 ? 'right' : 'left'
      else player.dir = dy > 0 ? 'down' : 'up'
      const ns: MoveState = running ? 'run' : 'walk'
      if (player.state !== ns) {
        player.state = ns
        player.animT = 0
      }
      player.animT += dt
    } else if (
      autoTarget &&
      canMove() &&
      player.state !== 'slice' &&
      player.state !== 'hit' &&
      player.state !== 'death'
    ) {
      // 自动寻路（点地行走 / 「下一步」引导）
      if (autoStep(dt)) {
        if (player.state !== 'walk') {
          player.state = 'walk'
          player.animT = 0
        }
        player.animT += dt
        autoStuck = 0
      } else {
        autoStuck += dt
        if (autoStuck > 0.9) {
          autoTarget = null
          autoStuck = 0
          combat.notify(player.x, player.y - 1.6, '那边过不去', '#94a3b8', 12)
        }
        player.state = 'idle'
        player.animT += dt
      }
    } else if (
      player.state !== 'idle' &&
      player.state !== 'slice' &&
      player.state !== 'hit' &&
      player.state !== 'death'
    ) {
      player.state = 'idle'
      player.animT = 0
    } else if (player.state === 'idle') {
      player.animT += dt
    }
    player.x = Math.min(Math.max(player.x, 1.5), world.width - 1.5)
    player.y = Math.min(Math.max(player.y, 1.8), world.height - 1.5)

    // 战斗更新（答题/浮层打开时全场冻结）
    combat.update(dt, player, !active)
    trial.update(dt, active && scene === 'dungeon' && player.state !== 'death')

    // 相机平滑跟随 + 边界钳制（源像素）；切场景时立即到位
    const vw = canvas.width / viewScale
    const vh = canvas.height / viewScale
    const mapPxW = world.width * TILE_SRC
    const mapPxH = world.height * TILE_SRC
    const targetX =
      mapPxW <= vw
        ? (mapPxW - vw) / 2
        : Math.min(Math.max(player.x * TILE_SRC - vw / 2, 0), mapPxW - vw)
    const targetY =
      mapPxH <= vh
        ? (mapPxH - vh) / 2
        : Math.min(Math.max(player.y * TILE_SRC - vh * 0.55, 0), mapPxH - vh)
    if (snapCam) {
      cam.x = targetX
      cam.y = targetY
      snapCam = false
    } else {
      const k = 1 - Math.pow(0.001, dt)
      cam.x += (targetX - cam.x) * k
      cam.y += (targetY - cam.y) * k
    }

    // 交互提示 + HUD 大号「进入 / 对话」按钮
    const easy = useEasyStore.getState().easy
    if (active && player.state !== 'death') {
      const it = nearestInteractable()
      const prompt = it ? (easy ? it.hint : it.prompt) : null
      if (s.prompt !== prompt) s.setPrompt(prompt)
      const btn: InteractButton | null = it ? { label: it.action, kind: it.kind } : null
      if (!sameInteract(s.interactButton, btn)) s.setInteractButton(btn)
    } else {
      if (s.prompt) s.setPrompt(null)
      if (s.interactButton) s.setInteractButton(null)
    }

    // 「下一步该做什么」引导目标
    const guide = active ? computeGuide() : null
    if (!sameGuide(s.guide, guide)) s.setGuide(guide)
  }

  // ---- 对象绘制 ----
  const objectFrame = (
    o: WorldObject,
    t: number
  ): { img: HTMLImageElement; sx: number; sy: number; sw: number; sh: number } => {
    const img = assets[o.img]
    if (o.frames) {
      const f = o.frames
      const idxF = Math.floor(t * f.fps) % f.count
      return {
        img,
        sx: f.axis === 'x' ? idxF * f.w : 0,
        sy: f.axis === 'y' ? idxF * f.h : 0,
        sw: f.w,
        sh: f.h,
      }
    }
    if (o.rect) return { img, sx: o.rect.x, sy: o.rect.y, sw: o.rect.w, sh: o.rect.h }
    return { img, sx: 0, sy: 0, sw: img.width, sh: img.height }
  }

  const drawShadow = (wx: number, wy: number, rw: number, alpha = 0.18) => {
    ctx.fillStyle = `rgba(8,10,20,${alpha})`
    ctx.beginPath()
    ctx.ellipse(wx - cam.x, wy - cam.y, rw, rw * 0.36, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  const isTree = (o: WorldObject) => o.img === 'trees1' || o.img === 'trees2' || o.img === 'trees3'

  /** 树冠是否正挡住玩家：玩家位于树冠宽度内、且树排在玩家前面（树根 y 更大） */
  const treeFadesPlayer = (o: WorldObject, f: { sw: number; sh: number }) => {
    if (!isTree(o)) return false
    const px = player.x * TILE_SRC
    const py = player.y * TILE_SRC
    const wx = o.bx * TILE_SRC
    const wy = o.by * TILE_SRC
    if (py >= wy) return false
    const halfW = f.sw * 0.44
    return px >= wx - halfW && px <= wx + halfW && py >= wy - f.sh * 0.96 && py <= wy + 4
  }

  const drawObject = (o: WorldObject, t: number) => {
    const f = objectFrame(o, t)
    const wx = o.bx * TILE_SRC
    const wy = o.by * TILE_SRC
    // 树冠挡住玩家时淡出，保证树下始终能看清自己与周围
    const fade = treeFadesPlayer(o, f)
    if (fade) {
      ctx.save()
      ctx.globalAlpha = 0.32
    }
    // 阴影：大树与建筑更宽
    const rw = Math.min(f.sw * 0.32, 40)
    if (f.sw >= 24) drawShadow(wx, wy - 1, rw, f.sw > 90 ? 0.22 : 0.16)
    const dx = wx - f.sw / 2 - cam.x
    const dy = wy - f.sh - cam.y
    if (o.flip) {
      ctx.save()
      ctx.translate(Math.round(wx - cam.x), 0)
      ctx.scale(-1, 1)
      ctx.drawImage(f.img, f.sx, f.sy, f.sw, f.sh, -f.sw / 2, wy - f.sh - cam.y, f.sw, f.sh)
      ctx.restore()
    } else {
      ctx.drawImage(f.img, f.sx, f.sy, f.sw, f.sh, Math.round(dx), Math.round(dy), f.sw, f.sh)
    }
    if (fade) ctx.restore()
  }

  const drawPortalRing = (p: WorldData['portals'][number], t: number) => {
    const cx = (p.tx + 0.5) * TILE_SRC - cam.x
    const cy = (p.ty + 0.55) * TILE_SRC - cam.y
    const rx = TILE_SRC * 0.62
    const ry = TILE_SRC * 0.3
    const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, TILE_SRC * 1.2)
    glow.addColorStop(0, p.color + '55')
    glow.addColorStop(1, p.color + '00')
    ctx.fillStyle = glow
    ctx.fillRect(cx - TILE_SRC * 1.2, cy - TILE_SRC * 1.2, TILE_SRC * 2.4, TILE_SRC * 2.4)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.strokeStyle = p.color
    ctx.lineWidth = 1
    ctx.globalAlpha = 0.9
    for (let ring = 0; ring < 2; ring++) {
      const rScale = ring === 0 ? 1 : 0.62
      const rot = t * (ring === 0 ? 1 : -1.4)
      ctx.beginPath()
      for (let a = 0; a < 6; a++) {
        const a0 = rot + (a * Math.PI) / 3
        ctx.ellipse(0, 0, rx * rScale, ry * rScale, 0, a0, a0 + Math.PI / 4.2)
      }
      ctx.stroke()
    }
    ctx.globalAlpha = 1
    ctx.restore()
  }

  const drawNameLabel = (text: string, sx: number, sy: number, color: string) => {
    ctx.font = `600 12px "PingFang SC", "Hiragino Sans GB", sans-serif`
    const w = ctx.measureText(text).width + 12
    ctx.fillStyle = 'rgba(12, 7, 28, 0.66)'
    ctx.beginPath()
    ctx.roundRect(sx - w / 2, sy - 10, w, 18, 9)
    ctx.fill()
    ctx.fillStyle = color
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, sx, sy)
  }

  const NPC_COLORS: Record<string, string> = {
    shuling: '#c4b5fd',
    jifen: '#93c5fd',
    juzhen: '#fdba74',
    gailv: '#6ee7b7',
    luobida: '#fda4af',
    newton: '#93c5fd',
    laibunizi: '#fcd34d',
  }

  /** 小地图（屏幕空间）：弥补视野范围，同时标出敌人 / 传送门 / 门 / NPC 方位 */
  const drawMinimap = (screenW: number) => {
    const compact = screenW < 700
    const mmW = compact ? 104 : 150
    const mmH = Math.round(((mmW - 8) * world.height) / world.width) + 8
    const mmX = compact ? screenW - mmW - 10 : 20
    const mmY = compact ? 250 : 122
    ctx.save()
    ctx.fillStyle = 'rgba(10, 7, 24, 0.78)'
    ctx.strokeStyle = 'rgba(148, 163, 253, 0.35)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(mmX, mmY, mmW, mmH, 10)
    ctx.fill()
    ctx.stroke()
    const ix = mmX + 4
    const iy = mmY + 4
    const iw = mmW - 8
    const ih = mmH - 8
    ctx.drawImage(minimap, ix, iy, iw, ih)
    const toX = (tx: number) => ix + (tx / world.width) * iw
    const toY = (ty: number) => iy + (ty / world.height) * ih
    for (const p of world.portals) {
      ctx.fillStyle = p.color
      ctx.fillRect(toX(p.tx + 0.5) - 1.5, toY(p.ty + 0.5) - 1.5, 3, 3)
    }
    for (const d of world.doors) {
      ctx.fillStyle = '#fcd34d'
      ctx.fillRect(toX(d.tx + 0.5) - 1.5, toY(d.ty + 0.5) - 1.5, 3, 3)
    }
    for (const n of world.npcs) {
      if (n.noInteract) continue
      ctx.fillStyle = '#7dd3fc'
      ctx.fillRect(toX(n.tx + 0.5) - 1, toY(n.ty + 0.5) - 1, 2, 2)
    }
    for (const m of combat.mobRadar()) {
      ctx.fillStyle = m.chase ? '#f87171' : 'rgba(248, 113, 113, 0.55)'
      ctx.beginPath()
      ctx.arc(toX(m.x), toY(m.y), m.chase ? 2.4 : 1.6, 0, Math.PI * 2)
      ctx.fill()
    }
    const px = toX(player.x)
    const py = toY(player.y)
    ctx.fillStyle = '#ffffff'
    ctx.beginPath()
    ctx.arc(px, py, 2.4, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = '#7dd3fc'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(px, py, 4.6, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }

  // ---- 渲染 ----
  const render = (t: number) => {
    const vw = canvas.width
    const vh = canvas.height
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, vw, vh)
    ctx.setTransform(viewScale, 0, 0, viewScale, 0, 0)
    ctx.imageSmoothingEnabled = false

    // 震屏
    const shX = combat.shakeT > 0 ? (Math.random() - 0.5) * combat.shakeT * 10 : 0
    const shY = combat.shakeT > 0 ? (Math.random() - 0.5) * combat.shakeT * 10 : 0
    const camX = cam.x + shX
    const camY = cam.y + shY

    // 地面 + 水面涟漪
    ctx.drawImage(groundCanvas, -Math.round(camX), -Math.round(camY))
    drawWaterRipples(ctx, world, camX, camY, vw / viewScale, vh / viewScale, t)

    // 传送门符文环（贴地）
    for (const p of world.portals) drawPortalRing(p, t)

    // 寻路目标标记（点地行走 / 「下一步」引导）
    if (autoTarget) {
      const cx = (autoTarget.x + 0.5) * TILE_SRC - camX
      const cy = (autoTarget.y + 0.62) * TILE_SRC - camY
      const pulse = 0.55 + Math.sin(t * 5) * 0.3
      ctx.save()
      ctx.globalAlpha = pulse
      ctx.strokeStyle = '#7dd3fc'
      ctx.lineWidth = 1.4
      ctx.beginPath()
      ctx.ellipse(cx, cy, TILE_SRC * 0.5, TILE_SRC * 0.24, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.globalAlpha = Math.min(1, pulse + 0.25)
      ctx.beginPath()
      ctx.moveTo(cx, cy - TILE_SRC * 0.5)
      ctx.lineTo(cx - 4, cy - TILE_SRC * 0.72)
      ctx.lineTo(cx + 4, cy - TILE_SRC * 0.72)
      ctx.closePath()
      ctx.fillStyle = '#7dd3fc'
      ctx.fill()
      ctx.restore()
    }

    // 室内出口门垫：琥珀色脉动光环
    if (scene !== 'outdoor' && world.doors.length > 0) {
      const d = world.doors[0]
      const cx = (d.tx + 0.5) * TILE_SRC - camX
      const cy = (d.ty + 0.62) * TILE_SRC - camY
      const pulse = 0.55 + Math.sin(t * 3.2) * 0.25
      ctx.save()
      ctx.globalAlpha = pulse * 0.35
      const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, TILE_SRC * 1.1)
      glow.addColorStop(0, '#fcd34d66')
      glow.addColorStop(1, '#fcd34d00')
      ctx.fillStyle = glow
      ctx.fillRect(cx - TILE_SRC * 1.1, cy - TILE_SRC * 1.1, TILE_SRC * 2.2, TILE_SRC * 2.2)
      ctx.globalAlpha = pulse
      ctx.strokeStyle = '#fcd34d'
      ctx.lineWidth = 1.4
      ctx.beginPath()
      ctx.ellipse(cx, cy, TILE_SRC * 0.72, TILE_SRC * 0.34, 0, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }

    // 战斗地面特效（冲击波环 / 矩阵牢笼）
    combat.drawGroundFx(ctx, camX, camY)

    // y 排序对象层
    type DrawItem = { sortY: number; draw: () => void }
    const items: DrawItem[] = []
    for (const o of world.objects) {
      // 视锥裁剪
      const f = objectFrame(o, t)
      const ox = o.bx * TILE_SRC - f.sw / 2
      const oy = o.by * TILE_SRC - f.sh
      if (ox + f.sw < camX - 32 || ox > camX + vw / viewScale + 32) continue
      if (oy + f.sh < camY - 32 || oy > camY + vh / viewScale + 32) continue
      items.push({ sortY: (o.by + (o.sortBias ?? 0)) * TILE_SRC, draw: () => drawObject(o, t) })
    }
    world.npcs.forEach((n, i) => {
      const f = npcFrame(assets, n.sprite, t + i * 0.7)
      if (!f) return
      const wx = (n.tx + 0.5) * TILE_SRC
      const wy = (n.ty + 0.95) * TILE_SRC
      items.push({
        sortY: wy,
        draw: () => {
          drawShadow(wx, wy - 1, f.sw * 0.26, 0.2)
          const dx = wx - f.sw / 2 - cam.x
          const dy = wy - f.sh - cam.y
          if (f.flip) {
            ctx.save()
            ctx.translate(Math.round(wx - cam.x), 0)
            ctx.scale(-1, 1)
            ctx.drawImage(f.img, f.sx, f.sy, f.sw, f.sh, -f.sw / 2, wy - f.sh - cam.y, f.sw, f.sh)
            ctx.restore()
          } else {
            ctx.drawImage(f.img, f.sx, f.sy, f.sw, f.sh, Math.round(dx), Math.round(dy), f.sw, f.sh)
          }
        },
      })
    })
    // 怪物（混沌兽）
    for (const it of combat.mobDrawItems(ctx, camX, camY)) items.push(it)
    // 玩家
    {
      const isAction =
        player.state === 'slice' || player.state === 'hit' || player.state === 'death'
      const f = isAction
        ? heroActionFrame(assets, player.state as HeroAction, player.dir, player.animT)
        : heroFrame(assets, player.dir, player.state as MoveState, player.animT)
      const wx = player.x * TILE_SRC
      const wy = player.y * TILE_SRC
      items.push({
        sortY: wy,
        draw: () => {
          drawShadow(wx, wy - 1, 7, 0.22)
          if (f.flip) {
            ctx.save()
            ctx.translate(Math.round(wx - camX), 0)
            ctx.scale(-1, 1)
            ctx.drawImage(f.img, f.sx, f.sy, f.sw, f.sh, -f.sw / 2, wy - f.sh - cam.y, f.sw, f.sh)
            ctx.restore()
          } else {
            ctx.drawImage(
              f.img,
              f.sx,
              f.sy,
              f.sw,
              f.sh,
              Math.round(wx - f.sw / 2 - camX),
              Math.round(wy - f.sh - cam.y),
              f.sw,
              f.sh
            )
          }
        },
      })
    }
    items.sort((a, b) => a.sortY - b.sortY)
    for (const it of items) it.draw()

    // 粒子（世界空间）
    particles.draw(ctx, camX, camY, t)

    // ---- 屏幕空间 ----
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    // NPC 名牌
    world.npcs.forEach((n) => {
      const sx = ((n.tx + 0.5) * TILE_SRC - camX) * viewScale
      const sy = ((n.ty + 0.95) * TILE_SRC - camY) * viewScale - 22 * viewScale
      if (sx < -60 || sx > vw + 60 || sy < -30 || sy > vh + 30) return
      drawNameLabel(n.name, sx, sy, NPC_COLORS[n.id] ?? '#e0e7ff')
    })
    // 室外：修炼馆门牌名（远处可见，方便发现入口）
    if (scene === 'outdoor') {
      world.doors.forEach((d) => {
        const sx = ((d.tx + 0.5) * TILE_SRC - camX) * viewScale
        const sy = ((d.ty + 0.3) * TILE_SRC - camY) * viewScale - 9 * viewScale
        if (sx < -80 || sx > vw + 80 || sy < -30 || sy > vh + 30) return
        drawNameLabel(`⚔ ${d.title}`, sx, sy, '#fcd34d')
      })
    }
    // 漂浮数学符号
    particles.drawSymbolsScreen(ctx, camX, camY, t, viewScale)
    // 战斗屏幕特效（符号风暴 / 飘字 / 追击警戒）
    combat.drawScreenFx(ctx, camX, camY, viewScale, vw, vh)
    // 室外小地图：全图范围、传送门、敌人与玩家位置
    if (scene === 'outdoor') drawMinimap(vw)
    // 受击红闪
    if (playerFlash > 0) {
      ctx.fillStyle = `rgba(190, 30, 40, ${Math.min(playerFlash, 0.35) * 0.55})`
      ctx.fillRect(0, 0, vw, vh)
    }
    // 暗角
    const vg = ctx.createRadialGradient(
      vw / 2,
      vh / 2,
      Math.min(vw, vh) * 0.42,
      vw / 2,
      vh / 2,
      Math.max(vw, vh) * 0.78
    )
    vg.addColorStop(0, 'rgba(20, 10, 40, 0)')
    vg.addColorStop(1, 'rgba(20, 10, 40, 0.28)')
    ctx.fillStyle = vg
    ctx.fillRect(0, 0, vw, vh)
  }

  // ---- 主循环 ----
  let raf = 0
  let last = performance.now()
  const tick = (now: number) => {
    const dt = Math.min((now - last) / 1000, 0.05)
    last = now
    update(dt)
    render(now / 1000)
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)

  // 运行时桥：HUD 的大按钮（下一步 / 进入对话）通过它触发寻路与交互
  const runtimeApi = {
    walkTo: (x: number, y: number, opts?: { interact?: boolean }) => {
      startWalkTo(x, y, opts?.interact ?? false)
    },
    interact: () => tryInteract(),
    playerPos: () => ({ x: player.x, y: player.y }),
    scene: () => scene,
  }
  setRuntime(runtimeApi)

  // 轻松模式：怪物不主动伤人；关闭后完全恢复原有战斗玩法
  const unsubEasy = useEasyStore.subscribe((state) => combat.setPacifist(state.easy))
  combat.setPacifist(useEasyStore.getState().easy)

  return {
    stop: () => {
      trial.stop()
      useWorld2DStore.getState().setTrialStatus(null)
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('resize', resize)
      window.removeEventListener('mathinsight:leave-hall', onLeaveHall)
      unsubEasy()
      // 只清理自己注册的那份（StrictMode 下可能已有新的实例接管）
      if (getRuntime() === runtimeApi) setRuntime(null)
    },
    teleport: (x: number, y: number) => {
      player.x = x
      player.y = y
    },
    mobPositions: () => combat.mobPositions(),
    fillMp: () => combat.fillMp(),
    scene: () => scene,
    viewInfo: () => ({
      scale: viewScale,
      cols: canvas.width / viewScale / TILE_SRC,
      rows: canvas.height / viewScale / TILE_SRC,
    }),
    playerPos: () => ({ x: player.x, y: player.y }),
    autoTarget: () => (autoTarget ? { x: autoTarget.x, y: autoTarget.y } : null),
    walkTo: (x, y) => {
      startWalkTo(x, y, false)
    },
    enterDungeon: () => switchScene('dungeon'),
    leaveDungeon: () => switchScene('outdoor'),
    startTrial: () => trial.start(),
    clearWave: () => combat.setWorld(world, scene !== 'dungeon'),
    damagePlayer: (amount: number) => combat.hurtPlayer(amount),
    killPlayer: () => combat.hurtPlayer(combat.hp),
    trial: () => ({
      active: trial.active,
      wave: trial.wave,
      phase: trial.phase,
      best: useMasteryStore.getState().trialBest,
    }),
  }
}
