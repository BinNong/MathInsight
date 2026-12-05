/**
 * 把 Manim 生成的原始报错翻译成学生看得懂的说明。
 *
 * 后端失败时写进 task.error 的是 Python 异常原文（可能是一整段堆栈或 SDK 的报错
 * JSON），直接印在界面上既吓人又没信息量。这里给出「发生了什么 + 怎么办」，
 * 原文收进可展开的「技术细节」里，方便排查但默认不打扰用户。
 */

export interface FriendlyManimError {
  /** 一句话说明出了什么事 */
  title: string
  /** 用户可以做什么 */
  advice: string
  /** 原始报错（供排查），已截断 */
  detail: string
}

const MAX_DETAIL_LENGTH = 4000

interface Rule {
  test: (raw: string) => boolean
  title: string
  advice: string
}

const RULES: Rule[] = [
  {
    test: (raw) => raw.includes('任务整体超时'),
    title: '生成超时',
    advice: 'AI 写代码加渲染视频超过了时间上限。把描述写简单一点、分辨率调低一些会快很多。',
  },
  {
    test: (raw) => raw.includes('代码安全检查失败') || raw.includes('代码包含危险操作'),
    title: '生成的代码被安全检查拦下',
    advice: 'AI 这次写出的代码里有系统不允许的操作。换个描述再试一次即可。',
  },
  {
    test: (raw) =>
      raw.includes('Traceback (most recent call last)') ||
      /\b(TypeError|NameError|SyntaxError|AttributeError|ValueError|ImportError|ModuleNotFoundError)\b/.test(
        raw
      ),
    title: 'AI 生成的动画代码运行出错',
    advice:
      'AI 写出的代码这次没能跑通，系统已经自动重试过几次。把描述写得更简单、更具体（例如「画一条 y = x² 的曲线，让它从左到右生长」）再试一次，通常就能通过。',
  },
  {
    test: (raw) => raw.includes('尝试多次仍失败'),
    title: 'AI 试了几次都没能生成可运行的动画',
    advice:
      '把描述写得更具体、更简单，例如「画一条 y = x² 的曲线，让它从左到右生长」，也可以把分辨率调到 720p。',
  },
  {
    test: (raw) => raw.includes('未配置') || raw.includes('API 密钥') || raw.includes('api_key'),
    title: 'AI 服务还没有配置',
    advice:
      '服务器缺少 LLM 密钥，无法生成动画。请让管理员在 .env 里配置 ANTHROPIC_API_KEY 或 OPENAI_API_KEY。',
  },
  {
    test: (raw) => raw.includes('视频已过期'),
    title: '视频已过期',
    advice: '生成结果只保留 24 小时，请重新生成一次。',
  },
  {
    test: (raw) => raw.includes('过于频繁') || raw.includes('429'),
    title: '请求太频繁了',
    advice: '请等几秒再试。',
  },
  {
    test: (raw) => raw.includes('Network Error') || raw.toLowerCase().includes('timeout'),
    title: '网络连接异常',
    advice: '请检查网络后重试。',
  },
  {
    test: (raw) => raw.includes('已取消'),
    title: '生成已取消',
    advice: '可以修改描述后重新生成。',
  },
]

export function explainManimError(raw: string | null | undefined): FriendlyManimError {
  const text = (raw ?? '').trim()
  if (!text) {
    return {
      title: '生成失败',
      advice: '这次没能生成动画。换个更简单、更具体的描述再试一次。',
      detail: '',
    }
  }
  const rule = RULES.find((item) => item.test(text))
  return {
    title: rule?.title ?? '生成失败',
    advice: rule?.advice ?? 'AI 没能完成这次动画生成。换个更简单、更具体的描述再试一次。',
    detail: text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}…` : text,
  }
}
