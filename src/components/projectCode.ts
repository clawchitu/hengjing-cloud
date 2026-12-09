// 「项目 ID」编号 → 内部 id（components/ProjectCodeSearch 的搭档，故障报警和操作日志两页共用）。
import { useOrgScope } from '../data/org'

export interface ProjectCodeResult {
  /** 要传给接口的内部 id；没填编号、或编号对不上时为 null */
  projectId: string | null
  /** 编号对不上：不查询，页面显示这段话 */
  block: { title: string; note?: string } | null
}

/**
 * 编号 → 内部 id。只在当前账号的组织范围（集成项目里的项目，和侧栏项目切换同一份）里对，整个编号一样才算；
 * 对不上就不查询，所以筛不到账号范围以外的项目，也筛不到非集成项目
 * （故障报警的 only_integrated 和 project_id 一起传时后端不按集成项目筛，12/9 实测）。
 * 组织范围这时一定已经读到了：没读到之前 OrgGate 不会把页面挂上来。
 */
export function useProjectCode(code: string): ProjectCodeResult {
  const scope = useOrgScope()
  if (!code) return { projectId: null, block: null }
  const hits = scope.data.projects.filter((p) => p.code === code)
  if (hits.length === 1) return { projectId: hits[0].id, block: null }
  if (hits.length === 0) return { projectId: null, block: { title: `没有项目 ID 为「${code}」的项目`, note: '请输入完整的项目 ID；只能搜索当前账号可见的项目' } }
  return { projectId: null, block: { title: `有 ${hits.length} 个项目的项目 ID 都是「${code}」，无法按它搜索` } }
}
