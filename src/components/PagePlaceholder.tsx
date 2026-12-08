import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { Card } from '@/components/ui/card'
import { Icon } from './legacy'

/** 菜单入口占位页（12/8 返工 P2）：只有标题和一句说明，不发任何请求；页面做好后整页替换 */
export function PagePlaceholder({ title, sub, icon }: { title: string; sub?: string; icon: IconDefinition }) {
  return (
    <div className="page">
      <div className="page-head"><div><h1>{title}</h1>{sub && <div className="sub">{sub}</div>}</div></div>
      <Card className="placeholder" role="status">
        <div className="ph-ico"><Icon icon={icon} /></div>
        <h3>{title}功能开发中</h3>
        <p>入口已就位，页面内容即将上线。</p>
      </Card>
    </div>
  )
}
