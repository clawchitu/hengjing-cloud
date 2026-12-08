// 主菜单「操作日志」（plan-v2 N4）。占位页，页面内容由后续 PR 替换。
import { faClockRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { PagePlaceholder } from '../components/PagePlaceholder'

export default function Logs() {
  return <PagePlaceholder title="操作日志" sub="当前账号可见范围内的操作记录" icon={faClockRotateLeft} />
}
