// 主菜单「故障报警」（所有项目的报警，plan-v2 N3）。占位页，页面内容由后续 PR 替换。
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { PagePlaceholder } from '../components/PagePlaceholder'

export default function Alarms() {
  return <PagePlaceholder title="故障报警" sub="所有项目的故障报警记录" icon={faTriangleExclamation} />
}
