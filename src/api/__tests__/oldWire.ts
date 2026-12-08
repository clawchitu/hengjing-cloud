// 12/8 之前的 200 / 210 回包（set_temp 等是 float / int32，不是 SetData）：手工写字节，不经过现在的 schema。
import { base64Encode, BinaryWriter, WireType } from '@bufbuild/protobuf/wire'

export interface OldRoom { id: number; name?: string; setTemp?: number; setHumi?: number; windSpeed?: number; eco?: number; switch?: number; isConnected?: boolean }
export function oldReply200(rooms: readonly OldRoom[]): string {
  const w = new BinaryWriter()
  for (const r of rooms) {
    w.tag(1, WireType.LengthDelimited).fork()
    w.tag(1, WireType.Varint).int64(r.id)
    if (r.name) w.tag(2, WireType.LengthDelimited).string(r.name)
    if (r.setTemp) w.tag(6, WireType.Bit32).float(r.setTemp)
    if (r.setHumi) w.tag(7, WireType.Bit32).float(r.setHumi)
    if (r.windSpeed) w.tag(8, WireType.Varint).int32(r.windSpeed)
    if (r.eco) w.tag(9, WireType.Varint).int32(r.eco)
    if (r.switch) w.tag(13, WireType.Varint).int32(r.switch)
    if (r.isConnected) w.tag(16, WireType.Varint).bool(true)
    w.join()
  }
  return base64Encode(w.finish())
}
