// 项目筛选（components/ProjectPick）的搭档：选中的项目还在不在当前账号的组织范围里。
import { useOrgScope } from '../data/org'

/**
 * 选中的项目 id 在组织范围（集成项目里的项目）里才拿去查询，否则当作没选（null）。
 * 平时只会从下拉里选，一定在范围里；这里防的是选完以后组织范围刷新、这个项目不在了：
 * 后端按单个 project_id 查询不做集成项目过滤（12/9 后端确认），不能把范围外的 id 发出去。
 */
export function useScopedProjectId(id: string): string | null {
  const projects = useOrgScope().data.projects
  return id && projects.some((p) => p.id === id) ? id : null
}
