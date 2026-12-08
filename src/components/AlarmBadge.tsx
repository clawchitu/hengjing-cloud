// 侧栏「故障报警」的数量角标：主菜单是所有项目的，项目内是当前项目的。0 或读不到时不显示。
import { useOngoingCount } from '../features/alarms'

function Count({ projectId }: { projectId: string | null }) {
  const n = useOngoingCount(projectId)
  if (!n) return null
  // 读屏念「故障报警 当前 3 条故障」
  return <><span className="sr-only">{n > 99 ? ' 当前超过 99 条故障' : ` 当前 ${n} 条故障`}</span><span className="nav-badge num" aria-hidden>{n > 99 ? '99+' : n}</span></>
}

/** 放在每个菜单项里，只有两处故障报警会取数 */
export function AlarmBadge({ to, projectId }: { to: string; projectId: string }) {
  return to === '/alarms' ? <Count projectId={null} /> : to === '/project-alarms' ? <Count projectId={projectId} /> : null
}
