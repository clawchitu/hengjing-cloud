// 统一控制的 React hook（只是批量控制器的薄封装，逻辑都在 batch.ts / rules.ts，便于单测）。
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createUnifiedBatch, type BatchDeps, type BatchState, type UnifiedBatch } from './batch'

/**
 * 统一控制页面用的批量控制器：控制器整个组件生命周期只建一次；依赖每次提交后换成最新值
 * （演示模式不重挂就换账号时，不能拿旧账号名比对）；卸载时在 layout effect 清理里同步 abort()
 */
export function useUnifiedBatch(deps: BatchDeps): UnifiedBatchControl {
  const ref = useRef(deps)
  useLayoutEffect(() => { ref.current = deps })
  const [batch] = useState(() => createUnifiedBatch({
    ...deps,
    getProjects: () => ref.current.getProjects(),
    refreshProjects: deps.refreshProjects ? (sig) => (ref.current.refreshProjects ?? deps.refreshProjects!)(sig) : undefined,
    getAccount: deps.getAccount ? () => (ref.current.getAccount ?? deps.getAccount!)() : undefined,
    send: deps.send ? (p, q, o) => (ref.current.send ?? deps.send!)(p, q, o) : undefined,
    query: deps.query ? (f, s) => (ref.current.query ?? deps.query!)(f, s) : undefined,
  }))
  useLayoutEffect(() => () => batch.abort(), [batch])
  const state = useSyncExternalStore(batch.subscribe, batch.getState, batch.getState)
  return { batch, state }
}
export interface UnifiedBatchControl { batch: UnifiedBatch; state: BatchState }
