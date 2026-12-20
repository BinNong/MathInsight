export interface World2DHandle {
  stop: () => void
  teleport: (x: number, y: number) => void
  mobPositions: () => { x: number; y: number; kind: string; hp: number }[]
  fillMp: () => void
  scene: () => string
  viewInfo: () => { scale: number; cols: number; rows: number }
  enterDungeon: () => void
  leaveDungeon: () => void
  startTrial: () => void
  clearWave: () => void
  damagePlayer: (amount: number) => void
  killPlayer: () => void
  trial: () => {
    active: boolean
    wave: number
    phase: 'countdown' | 'fighting' | 'cleared'
    best: number
  }
}

export interface World3DHandle {
  playerPos: () => { x: number; y: number; z: number }
  teleport: (x: number, z: number, yaw?: number) => void
}

declare global {
  interface Window {
    __world2d: World2DHandle
    __world3d: World3DHandle
  }
}
