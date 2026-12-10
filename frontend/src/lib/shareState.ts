/**
 * 实验状态分享：把页面的关键参数编码进 URL，让「某个具体状态」可以被复制、收藏、
 * 布置成作业——别人打开链接就能复现同一张图。
 *
 * 设计要点：
 * - 只写出与默认值不同的键，默认状态的链接保持干净（?f=... 只在改了参数后才出现）；
 * - 写入走 setSearchParams(replace)，不绕过路由：RouteEffects / recordRecent 依赖 location；
 * - 保留页面自己的其它查询参数，只增删本页面声明的键；
 * - 复制链接时用「最新值」现算 URL，不依赖防抖是否已经落盘；
 * - 页面没接这个 hook 时不注册，外壳据此隐藏「复制链接」按钮，避免给出空链接。
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router-dom'

export type ShareValue = string | number | boolean
export type ShareParams = Record<string, ShareValue>

/**
 * 把推断出来的字面量类型放宽回基础类型。
 * 没有这一步，useShareState({ ev: true }) 会把 T 推断成 { ev: true }，
 * 之后 publish 一个 boolean 就会被类型系统拒掉。
 */
type Widen<V> = V extends boolean
  ? boolean
  : V extends number
    ? number
    : V extends string
      ? string
      : V
type Widened<T> = { [K in keyof T]: Widen<T[K]> }

/** 按默认值的类型解析单个值；缺失或非法一律回退到默认值 */
function parseValue(raw: string | null, fallback: ShareValue): ShareValue {
  if (raw === null) return fallback
  // 空串不能交给 Number：Number('') 会得到 0，把「没写参数」变成「参数是 0」
  if (raw.trim() === '') return fallback
  if (typeof fallback === 'number') {
    const parsed = Number(raw.trim())
    return Number.isFinite(parsed) ? parsed : fallback
  }
  if (typeof fallback === 'boolean') {
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
    return fallback
  }
  return raw
}

/** 从查询串读出初值；键集合以 defaults 为准，URL 里多余的键忽略 */
export function parseShareParams<T extends ShareParams>(defaults: T, search: string): T {
  const params = new URLSearchParams(search)
  const result: Record<string, ShareValue> = {}
  for (const key of Object.keys(defaults)) {
    result[key] = parseValue(params.get(key), defaults[key])
  }
  return result as T
}

/**
 * 在现有查询串上增删本页面声明的键：与默认值相同的键删掉，其余写入。
 * 返回值带前导 ?，没有参数时返回空串。
 */
export function buildShareSearch(
  current: string,
  values: ShareParams,
  defaults: ShareParams
): string {
  const params = new URLSearchParams(current)
  for (const key of Object.keys(defaults)) {
    const value = values[key]
    if (value === undefined || value === null || value === defaults[key]) {
      params.delete(key)
      continue
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      params.delete(key)
      continue
    }
    params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
  }
  const next = params.toString()
  return next ? `?${next}` : ''
}

/**
 * 解析 JSON 形式的参数（数组 / 对象，例如矩阵、方程组系数、事件列表）。
 * 解析失败或形状不符时回退到默认值——坏链接不能让页面崩掉。
 *
 * 用法：
 *   const ics = parseJsonParam(shared.ics, DEFAULT_ICS, (v): v is number[] =>
 *     Array.isArray(v) && v.length <= 6 && v.every((x) => typeof x === 'number'))
 */
export function parseJsonParam<T>(
  raw: string | null,
  fallback: T,
  isValid: (value: unknown) => value is T
): T {
  if (raw === null || raw.trim() === '') return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    return isValid(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

/**
 * 形状守卫：对象的键集合、顺序与默认值一致，且每个值都是有限数字。
 * 键顺序也要一致——publish 时用 JSON.stringify 比较是否等于默认值，
 * 顺序不同会让「其实没变」的参数被写进链接。
 *
 * 用法：
 *   const mean = parseJsonParam(shared.mean, DEFAULT_MEAN, isNumberRecord(DEFAULT_MEAN))
 */
export function isNumberRecord<T extends object>(defaults: T): (value: unknown) => value is T {
  const keys = Object.keys(defaults)
  return (value: unknown): value is T => {
    if (typeof value !== 'object' || value === null) return false
    const record = value as Record<string, unknown>
    if (Object.keys(record).join(',') !== keys.join(',')) return false
    return keys.every((key) => typeof record[key] === 'number' && Number.isFinite(record[key]))
  }
}

/* ---------- 当前页面是否可分享（外壳按钮据此显示） ---------- */

type UrlBuilder = () => string
let currentBuilder: UrlBuilder | null = null
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): boolean {
  return currentBuilder !== null
}

/** 注册当前页面的链接构造器；返回注销函数 */
export function registerShareUrl(builder: UrlBuilder): () => void {
  currentBuilder = builder
  notify()
  return () => {
    if (currentBuilder === builder) {
      currentBuilder = null
      notify()
    }
  }
}

/** 外壳用：当前页面是否发布了可分享状态 */
export function useShareUrlAvailable(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** 现算当前分享链接；页面没接 hook 时返回 null */
export function currentShareUrl(): string | null {
  if (!currentBuilder || typeof window === 'undefined') return null
  return currentBuilder()
}

/** 复制当前分享链接；成功返回 true */
export async function copyShareUrl(): Promise<boolean> {
  const url = currentShareUrl()
  if (!url) return false
  try {
    await navigator.clipboard.writeText(url)
    return true
  } catch {
    // 非安全上下文或权限被拒：退回 execCommand
    try {
      const area = document.createElement('textarea')
      area.value = url
      area.setAttribute('readonly', '')
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const copied = document.execCommand('copy')
      document.body.removeChild(area)
      return copied
    } catch {
      return false
    }
  }
}

export interface ShareState<T extends ShareParams> {
  /** 挂载时从 URL 读到的初值，之后不再变化 */
  initial: T
  /** 把当前值写进 URL（250ms 防抖、replace、不进历史栈） */
  publish: (values: T) => void
}

/** 页面拿到的状态类型：字面量已放宽，publish 可以传任意 boolean / number / string */
export type SharedState<T extends ShareParams> = ShareState<Widened<T>>

/**
 * 页面用法：
 *   const share = useShareState({ f: 'sin(x)/x', x0: 0, eps: 0.2 })
 *   const [fn, setFn] = useState(share.initial.f)
 *   useEffect(() => { share.publish({ f: fn, x0, eps }) }, [fn, x0, eps, share.publish])
 *
 * defaults 的类型决定解析方式：number 会校验有限性，boolean 接受 1/0/true/false。
 */
export function useShareState<T extends ShareParams>(defaults: T): SharedState<T> {
  const [, setParams] = useSearchParams()
  const defaultsRef = useRef<ShareParams>(defaults)
  defaultsRef.current = defaults

  const initialRef = useRef<Widened<T> | null>(null)
  if (initialRef.current === null) {
    initialRef.current = parseShareParams(
      defaults,
      typeof window === 'undefined' ? '' : window.location.search
    ) as Widened<T>
  }
  const latestRef = useRef<Widened<T>>(initialRef.current)
  const lastWrittenRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const write = useCallback(
    (values: Widened<T>) => {
      const next = buildShareSearch(window.location.search, values, defaultsRef.current)
      if (next === lastWrittenRef.current) return
      lastWrittenRef.current = next
      setParams(new URLSearchParams(next), { replace: true })
    },
    [setParams]
  )

  const publish = useCallback(
    (values: Widened<T>) => {
      latestRef.current = values
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        write(latestRef.current)
      }, 250)
    },
    [write]
  )

  useEffect(() => {
    const build = () => {
      const search = buildShareSearch(
        window.location.search,
        latestRef.current,
        defaultsRef.current
      )
      return `${window.location.origin}${window.location.pathname}${search}`
    }
    return registerShareUrl(build)
  }, [])

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    },
    []
  )

  return { initial: initialRef.current, publish }
}
