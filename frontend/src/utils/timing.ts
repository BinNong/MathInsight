/**
 * 防抖函数
 * @param func 要防抖的函数
 * @param wait 等待时间（毫秒）
 * @returns 防抖后的函数
 */
// 约束用 `never[]` 而不是 `any[]`：`never` 可以赋值给任何形参类型，
// 因此任何具体签名的函数都能匹配，同时不引入 `any`。
export function debounce<T extends (...args: never[]) => void>(func: T, wait: number): T {
  let timeout: ReturnType<typeof setTimeout> | null = null
  const call = func as unknown as (...args: unknown[]) => void
  return ((...args: unknown[]) => {
    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(() => call(...args), wait)
  }) as unknown as T
}
