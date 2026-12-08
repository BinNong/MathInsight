import { ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import FloatingPanel from './FloatingPanel'
import GuideTaskCard, { GuideDefinitionSection, GuideReadouts } from './GuideTaskCard'
import ControlTips from './ControlTips'
import { getModuleByPath } from '../data/subjects'
import { getModuleGuide } from '../data/moduleGuides'
import { copyShareUrl, useShareUrlAvailable } from '../lib/shareState'

interface VisualizationWorkspaceProps {
  controls: ReactNode
  visualization: ReactNode
  infoPanels?: ReactNode
  visualizationTitle?: string
  defaultFloating?: boolean
  /** 新手引导对应的模块 id；缺省时按当前路由推断 */
  moduleId?: string
}

const LAYOUT_STORAGE_KEY = 'mathinsight:workspace-layout'

interface LayoutPrefs {
  /** 左侧控制面板是否收起 */
  controlsCollapsed: boolean
  /** 右侧说明栏是否收起 */
  infoCollapsed: boolean
}

function readLayout(): LayoutPrefs {
  const fallback: LayoutPrefs = { controlsCollapsed: false, infoCollapsed: false }
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<LayoutPrefs>
    return {
      controlsCollapsed: parsed.controlsCollapsed === true,
      infoCollapsed: parsed.infoCollapsed === true,
    }
  } catch {
    return fallback
  }
}

export default function VisualizationWorkspace({
  controls,
  visualization,
  infoPanels,
  visualizationTitle = '可视化',
  defaultFloating = false,
  moduleId,
}: VisualizationWorkspaceProps) {
  const location = useLocation()
  // 引导内容按模块给；页面不传 moduleId 时用路由推断，实验页无需逐个改造
  const guide = getModuleGuide(moduleId ?? getModuleByPath(location.pathname)?.id)

  const [isFloating, setIsFloating] = useState(defaultFloating)
  const [layout, setLayout] = useState<LayoutPrefs>(readLayout)
  // 页面接了 useShareState 才有可分享状态；没接的页面不给按钮，避免复制出空链接
  const shareAvailable = useShareUrlAvailable()
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')
  const copyTimer = useRef<number | null>(null)

  const handleCopyLink = useCallback(async () => {
    const copied = await copyShareUrl()
    setCopyState(copied ? 'ok' : 'fail')
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 2000)
  }, [])

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    },
    []
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout))
    } catch {
      // 隐私模式下 localStorage 可能不可写：布局偏好只是锦上添花
    }
  }, [layout])

  const toggleControls = useCallback(() => {
    setLayout((current) => ({ ...current, controlsCollapsed: !current.controlsCollapsed }))
  }, [])

  const toggleInfo = useCallback(() => {
    setLayout((current) => ({ ...current, infoCollapsed: !current.infoCollapsed }))
  }, [])

  const hasInfoPanels = infoPanels !== undefined && infoPanels !== null
  // 说明栏：有页面自己的说明面板，或者有引导里的严格定义，就都放在最后
  const showInfo = (hasInfoPanels || Boolean(guide?.definition)) && !layout.infoCollapsed

  return (
    <div className="workspace-shell">
      {guide && <GuideTaskCard guide={guide} />}

      <div
        className={`visualization-workspace ${isFloating ? 'floating-active' : ''} ${
          showInfo ? '' : 'no-info'
        } ${layout.controlsCollapsed ? 'controls-collapsed' : ''}`}
      >
        {!layout.controlsCollapsed && (
          <aside className="workspace-controls" aria-label="实验控制">
            <ControlTips tips={guide?.controlTips}>{controls}</ControlTips>
          </aside>
        )}

        <section className="workspace-visualization" aria-label={visualizationTitle}>
          <div className="workspace-visualization-toolbar">
            <span className="workspace-visualization-title">{visualizationTitle}</span>
            <div className="workspace-toolbar-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={layout.controlsCollapsed}
                onClick={toggleControls}
                title={
                  layout.controlsCollapsed
                    ? '展开左侧控制面板'
                    : '收起左侧控制面板，把空间让给图表'
                }
              >
                {layout.controlsCollapsed ? '▶ 展开控制' : '◀ 收起控制'}
              </button>
              {(hasInfoPanels || Boolean(guide?.definition)) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  aria-pressed={layout.infoCollapsed}
                  onClick={toggleInfo}
                  title={
                    layout.infoCollapsed ? '展开右侧说明栏' : '收起右侧说明栏，把空间让给图表'
                  }
                >
                  {layout.infoCollapsed ? '◀ 展开说明' : '收起说明 ▶'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-pressed={isFloating}
                onClick={() => setIsFloating((current) => !current)}
                title={isFloating ? '嵌入页面' : '弹出为浮动窗口'}
              >
                {isFloating ? '⛶ 嵌入' : '⛶ 弹出'}
              </button>
              {shareAvailable && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={handleCopyLink}
                  title="把当前参数状态编码进链接，复制后别人打开即可复现这张图"
                >
                  {copyState === 'ok'
                    ? '✓ 链接已复制'
                    : copyState === 'fail'
                      ? '复制失败，请手动复制地址栏'
                      : '🔗 复制链接'}
                </button>
              )}
            </div>
          </div>

          {guide && <GuideReadouts readouts={guide.readouts} />}

          {!isFloating && <div className="workspace-visualization-body">{visualization}</div>}
        </section>

        {showInfo && (
          <aside className="workspace-info" aria-label="学习说明">
            {infoPanels}
            {/* 内容分层：通俗引导在页首，交互在中间，严格定义永远排在最后 */}
            {guide?.definition && <GuideDefinitionSection definition={guide.definition} />}
          </aside>
        )}

        {isFloating && (
          <FloatingPanel
            title={visualizationTitle}
            onClose={() => setIsFloating(false)}
            defaultWidth={760}
            defaultHeight={560}
          >
            <div className="workspace-floating-body">{visualization}</div>
          </FloatingPanel>
        )}
      </div>
    </div>
  )
}
