// 修改密码（plan-v2 N2，界面按 docs/plan-v2-界面设计.md 第 2 节）：独立页面，入口在顶栏用户菜单。
// 成功后退出登录回登录页（账号预填、提示「密码已修改，请用新密码登录」），不自动登录。密码不写存储、不进日志和报错文案。
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { faEye, faEyeSlash, faLock } from '@fortawesome/free-solid-svg-icons'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Icon } from '../components/legacy'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { InputGroup, InputGroupInput } from '@/components/ui/input'
import { useApp } from '../app/store'
import { changeMyPassword } from '../api/auth'
import { isMockMode } from '../api/config'
import { isApiError } from '../api/errors'
import { PASSWORD_CHANGED_NOTICE, setLoginHandoff } from '../features/account/handoff'
import { clearRemembered } from '../features/account/remember'
import { isWrongOldPassword, PASSWORD_TEXT, passwordDefaults, passwordSchema, type PasswordValues } from './passwordSchema'

const FIELDS = [
  { name: 'oldPassword', label: '原密码', autoComplete: 'current-password' },
  { name: 'newPassword', label: '新密码', autoComplete: 'new-password' },
  { name: 'confirm', label: '确认新密码', autoComplete: 'new-password' },
] as const

export default function Password() {
  const { user, logout } = useApp()
  const nav = useNavigate()
  const form = useForm<PasswordValues>({ resolver: zodResolver(passwordSchema), defaultValues: passwordDefaults, mode: 'onBlur' })
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [error, setError] = useState('')
  const busy = form.formState.isSubmitting

  const onSubmit = async ({ oldPassword, newPassword }: PasswordValues) => {
    setError('')
    // 演示数据模式：不发请求，固定走成功流程（演示账号的密码不会变）
    if (!__HJC_MOCK__ || !isMockMode()) {
      try {
        await changeMyPassword(oldPassword, newPassword)
      } catch (e) {
        // 登录已失效：会话层会跳回登录页，这里不再叠一条提示
        if (isApiError(e) && e.kind === 'unauthenticated') return
        const text = isApiError(e) ? (e.kind === 'network' || e.kind === 'timeout' ? PASSWORD_TEXT.network : e.message || PASSWORD_TEXT.failed) : PASSWORD_TEXT.failed
        if (isApiError(e) && e.kind === 'bad_request' && isWrongOldPassword(e.message)) {
          form.resetField('oldPassword')
          form.setError('oldPassword', { type: 'server', message: e.message }, { shouldFocus: true })
          return
        }
        setError(text)
        return
      }
    }
    // 成功：清掉页面记住的账号名，带上账号和提示去登录页，然后退出（守卫会跳到 /login）
    clearRemembered()
    setLoginHandoff({ account: user.username, notice: PASSWORD_CHANGED_NOTICE })
    logout()
  }
  // 回到来之前的页面；没有来路（直接打开的地址）回首页
  const cancel = () => { if (window.history.state?.idx > 0) nav(-1); else nav('/home') }

  return (
    <div className="page">
      <div className="page-head"><div><h1>修改密码</h1><div className="sub">为当前账号 {user.username} 设置新密码。修改成功后需要重新登录。</div></div></div>
      <Card className="password-card">
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} noValidate aria-label="修改密码">
            {/* 让浏览器的密码管理器知道更新的是哪个账号 */}
            <input type="text" name="username" autoComplete="username" value={user.username} readOnly hidden />
            {FIELDS.map((f) => (
              <FormField key={f.name} control={form.control} name={f.name} render={({ field }) => (
                <FormItem asWrapper className="password-item">
                  <FormLabel>{f.label}</FormLabel>
                  <InputGroup variant="field">
                    <Icon icon={faLock} />
                    <FormControl>
                      <InputGroupInput className="text-[13.5px] text-foreground" {...field} type={shown[f.name] ? 'text' : 'password'} autoComplete={f.autoComplete} readOnly={busy} style={{ letterSpacing: shown[f.name] ? 0 : 4 }} />
                    </FormControl>
                    <button type="button" className="border-0 bg-transparent p-0 text-faint" aria-label={`${shown[f.name] ? '隐藏' : '显示'}${f.label}`} aria-pressed={!!shown[f.name]} onClick={() => setShown((s) => ({ ...s, [f.name]: !s[f.name] }))}><Icon icon={shown[f.name] ? faEye : faEyeSlash} /></button>
                  </InputGroup>
                  <FormMessage className="mt-1.5" />
                </FormItem>
              )} />
            ))}
            {error && <p className="password-error" role="alert">{error}</p>}
            <div className="password-actions">
              <Button type="submit" variant="primary" disabled={busy}>{busy ? '提交中…' : '确认修改'}</Button>
              <Button type="button" variant="link" disabled={busy} onClick={cancel}>取消</Button>
            </div>
          </form>
        </Form>
      </Card>
    </div>
  )
}
