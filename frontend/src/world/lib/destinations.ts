import { gradientHeight } from './terrain'

export interface WorldDestination {
  id: string
  name: string
  icon: string
  color: string
  tagline: string
  detail: string
  /** 世界坐标 x / z */
  x: number
  z: number
  /** 水平朝向（弧度）：0 = 朝北（-Z） */
  yaw: number
}

/** 开场屏与「群岛导航」里的一键目的地 */
export const WORLD_DESTINATIONS: WorldDestination[] = [
  {
    id: 'gradient',
    name: '梯度山脉',
    icon: '⛰',
    color: '#22d3ee',
    tagline: '行走在函数曲面 z = f(x, y) 上',
    detail: '跟着发光的最速下降流线，一路滑到谷底光柱。',
    x: 43,
    z: 13,
    yaw: 0,
  },
  {
    id: 'matrix',
    name: '矩阵岛 · 矩阵之门',
    icon: '▦',
    color: '#a78bfa',
    tagline: '5×5×5 立方点阵实时变换',
    detail: '靠近装置按 E 切换矩阵，看空间被拉伸、旋转、压扁。',
    x: -49,
    z: -8.5,
    yaw: Math.PI,
  },
  {
    id: 'probability',
    name: '概率之岛 · 骰子雨',
    icon: '🎲',
    color: '#f472b6',
    tagline: '两枚骰子堆成真实直方图',
    detail: '900 枚骰子落下，柱子慢慢收敛到理论分布。',
    x: 0,
    z: 52,
    yaw: 0,
  },
  {
    id: 'portal',
    name: '传送门阵列 · 7 个实验室',
    icon: '✦',
    color: '#fcd34d',
    tagline: '走进光环，打开交互实验室',
    detail: '知识星图、ε-δ 极限、导数切线、多元函数、矩阵、大数定律与中心极限定理。',
    x: 0,
    z: -5,
    yaw: 0,
  },
]

export interface WorldPortalDef {
  position: [number, number, number]
  route: string
  title: string
  color: string
}

/** 3D 群岛上的传送门：走进光环即打开对应交互实验室 */
export const WORLD_PORTALS: WorldPortalDef[] = [
  { position: [0, 2.2, -9], route: '/knowledge-map', title: '知识星图', color: '#f0abfc' },
  { position: [-4.5, 2.2, -59], route: '/limit', title: 'ε-δ 极限实验室', color: '#67e8f9' },
  {
    position: [4.5, 2.2, -59],
    route: '/derivative',
    title: '导数与切线实验室',
    color: '#34d399',
  },
  {
    position: [43, gradientHeight(43, 6) + 2.2, 6],
    route: '/multivariate',
    title: '多元函数实验室',
    color: '#22d3ee',
  },
  { position: [-49, 2.2, 8], route: '/matrix', title: '矩阵变换实验室', color: '#a78bfa' },
  { position: [-6, 2.2, 44], route: '/probability', title: '大数定律实验室', color: '#fcd34d' },
  {
    position: [6, 2.2, 44],
    route: '/clt',
    title: '中心极限定理实验室',
    color: '#fb923c',
  },
]
