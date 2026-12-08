import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/errors'
import { consoleLogger, errorKindOf, makeEntry } from '../log'

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDU2In0.c2lnbmF0dXJlc2lnbmF0dXJl'
const PID = '66cfd7959fb60d63c917fd0a'

describe('日志脱敏', () => {
  it('项目编号保留（经 Chitu 决定），项目 id 及其片段一律不记', () => {
    const e = makeEntry('send', { projectCodes: ['240829001', '260911001', '240829001'], ...({ projectId: PID } as object) })
    expect(e.projectCodes).toEqual(['240829001', '260911001'])
    expect(JSON.stringify(e)).not.toMatch(/66cf|fd0a|projectId/)
  })

  it('只保留白名单里的代码、字段名、错误 kind；其他一律丢掉（含批次号、执行记录内容）', () => {
    const e = makeEntry('failure', {
      projectCodes: ['240829001'],
      codes: ['REJECTED', `x ${JWT}`, 'user_id=u1'],
      fields: ['roomTemp', 'user_id', '房间11'],
      error: new ApiError('ctrl', `失败 ${JWT} user_id=u-secret 项目 ${PID}`),
      // 调用方塞进来的多余东西
      ...({ projectId: PID, message: 'RAW', query: { roomTemp: 24 }, user_id: 'u-secret', batchId: 'B-1', rows: [{ message: '屏忙' }] } as object),
    }, new Date(0))
    expect(e).toEqual({ event: 'failure', at: '1970-01-01T00:00:00.000Z', projectCodes: ['240829001'], codes: ['REJECTED'], errorKind: 'ctrl', fields: ['roomTemp'] })
  })

  it('非数字的项目编号不记；非 ApiError 的错误只记 other；不认识的事件记 blocked', () => {
    expect(makeEntry('blocked', { projectCodes: [`abc ${JWT}`] }).projectCodes).toBeUndefined()
    expect(errorKindOf(new Error('raw text'))).toBe('other')
    expect(errorKindOf({ kind: 'u-secret' })).toBe('other')
    expect(errorKindOf(undefined)).toBeUndefined()
    expect(makeEntry('x' as never).event).toBe('blocked')
  })

  it('consoleLogger 输出 JSON 一行', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {})
    consoleLogger(makeEntry('cancel', { projectCodes: ['240829001'] }))
    expect(spy).toHaveBeenCalledWith('[unified-ctrl]', expect.stringContaining('"event":"cancel"'))
    spy.mockRestore()
  })
})
