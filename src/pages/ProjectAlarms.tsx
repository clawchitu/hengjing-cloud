// 项目数据「故障报警」（当前项目还存在的故障，plan-v2 N5）。占位页，页面内容由后续 PR 替换。
// 项目离线时这页也显示（Layout 的 NAV_PROJECT 里标了 offlineOk）。
import { faBell } from '@fortawesome/free-solid-svg-icons'
import { PagePlaceholder } from '../components/PagePlaceholder'
import { useCurrentProject } from '../data/org'

export default function ProjectAlarms() {
  const { project } = useCurrentProject()
  return <PagePlaceholder title="故障报警" sub={project ? `${project.name} · 当前项目未结束的故障` : undefined} icon={faBell} />
}
