import { WorkingLinks } from '../scripts/core/workingLinks'
import { Stream } from '../scripts/models'
import { describe, expect, it } from 'vitest'

const link = (url: string) => ({ url }) as Stream
const OK = { ok: true, code: 'OK' }
const FAILED = { ok: false, code: 'TIMEOUT' }
const LIMITED = { ok: false, code: 'HTTP_429_TOO_MANY REQUESTS' }

function find(
  channels: Record<string, string[]>,
  getStatus: (url: string) => { ok: boolean; code: string; retryAfter?: number }
) {
  const tested: string[] = []
  const tester = {
    test: async ({ url }: Stream) => {
      tested.push(url)
      return { status: getStatus(url) }
    }
  }
  const links = new Map(Object.entries(channels).map(([id, urls]) => [id, urls.map(link)]))

  return new WorkingLinks({ tester, parallel: 10 }).find(links).then(working => ({
    tested,
    working: Object.fromEntries([...working].map(([id, stream]) => [id, stream.url]))
  }))
}

describe('WorkingLinks', () => {
  it('uses the next link if the main one is broken', async () => {
    const { working } = await find({ a: ['http://a/1', 'http://b/2'] }, url =>
      url === 'http://b/2' ? OK : FAILED
    )

    expect(working).toEqual({ a: 'http://b/2' })
  })

  it('gives a failed channel two more chances', async () => {
    let attempts = 0
    const { working } = await find({ a: ['http://a/1'], b: ['http://b/1'] }, url =>
      url === 'http://a/1' && ++attempts === 3 ? OK : FAILED
    )

    expect(working).toEqual({ a: 'http://a/1' })
  })

  it('waits as long as the host asks', async () => {
    let allowedAt = 0
    let ignored = 0
    const channels = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`c${i}`, [`http://limited/${i}`]])
    )
    const { working } = await find(channels, () => {
      const now = Date.now()
      // The requests sent at the same time as the first one cannot know about the limit yet
      if (now < allowedAt && allowedAt - now < 180) ignored++
      if (now < allowedAt) return { ...LIMITED, retryAfter: 0.2 }
      allowedAt = now + 200
      return OK
    })

    expect(Object.keys(working)).toHaveLength(5)
    expect(ignored).toBeLessThanOrEqual(4)
  })

  it('gives up on a host that never answers or asks to wait for too long', async () => {
    const channels = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`c${i}`, [`http://limited/${i}`]])
    )
    const never = await find(channels, () => ({ ...LIMITED, retryAfter: 0 }))
    const tooLong = await find(channels, () => ({ ...LIMITED, retryAfter: 3600 }))

    expect(never.working).toEqual({})
    expect(never.tested.length).toBeLessThanOrEqual(13)
    expect(tooLong.tested.length).toBeLessThanOrEqual(10)
  })
})
