import type { StreamTesterResult } from './streamTester'
import type { Stream } from '../models'
import { eachLimit } from 'async'

const PASSES = 3
const MAX_ATTEMPTS = 3
const DEFAULT_RETRY_AFTER = 5
const MAX_RETRY_AFTER = 60

type Channel = [streamId: string, links: Stream[]]

type WorkingLinksProps = {
  tester: { test(stream: Stream): Promise<StreamTesterResult> }
  parallel: number
  onPass?: (total: number) => void
  onTested?: () => void
  onPassEnd?: () => void
}

// Finds the first working link of each channel. The channels without one are tested again in
// the next passes, because some links fail only from time to time. The hosts that limit the
// number of requests are left for the next pass and then tested one link at a time, waiting as
// long as they ask.
export class WorkingLinks {
  working = new Map<string, Stream>()
  private props: WorkingLinksProps
  private limitedHosts = new Map<string, number>()
  private abandonedHosts = new Set<string>()

  constructor(props: WorkingLinksProps) {
    this.props = props
  }

  async find(channels: Map<string, Stream[]>): Promise<Map<string, Stream>> {
    for (let pass = 0; pass < PASSES; pass++) {
      const pending = [...channels].filter(([streamId]) => !this.working.has(streamId))
      if (!pending.length) break

      this.props.onPass?.(pending.length)
      await this.runPass(pending)
      this.props.onPassEnd?.()
    }

    return this.working
  }

  private async runPass(channels: Channel[]) {
    const regular: Channel[] = []
    const limited = new Map<string, Channel[]>()
    for (const channel of channels) {
      const host = channel[1].map(getHost).find(host => this.limitedHosts.has(host))
      if (host) limited.set(host, [...(limited.get(host) || []), channel])
      else regular.push(channel)
    }

    await Promise.all([
      eachLimit(regular, this.props.parallel, async (channel: Channel) => {
        await this.testChannel(channel, stream => this.testOnce(stream))
      }),
      ...[...limited.values()].map(async hostChannels => {
        for (const channel of hostChannels) {
          await this.testChannel(channel, stream => this.testPatiently(stream))
        }
      })
    ])
  }

  private async testChannel(
    [streamId, links]: Channel,
    test: (stream: Stream) => Promise<boolean>
  ) {
    for (const stream of links) {
      if (await test(stream)) {
        this.working.set(streamId, stream)
        break
      }
    }
    this.props.onTested?.()
  }

  private async testOnce(stream: Stream): Promise<boolean> {
    if (this.limitedHosts.has(getHost(stream))) return false

    const { status } = await this.props.tester.test(stream)
    if (isRateLimited(status)) this.limitHost(stream, status)

    return status.ok
  }

  private async testPatiently(stream: Stream): Promise<boolean> {
    const host = getHost(stream)
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (this.abandonedHosts.has(host)) return false

      const delay = (this.limitedHosts.get(host) || 0) - Date.now()
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))

      const { status } = await this.props.tester.test(stream)
      if (!isRateLimited(status)) return status.ok

      this.limitHost(stream, status)
    }
    this.abandonedHosts.add(host)

    return false
  }

  private limitHost(stream: Stream, { retryAfter }: StreamTesterResult['status']) {
    const host = getHost(stream)
    const seconds = retryAfter ?? DEFAULT_RETRY_AFTER
    if (seconds > MAX_RETRY_AFTER) this.abandonedHosts.add(host)

    this.limitedHosts.set(host, Date.now() + seconds * 1000)
  }
}

function getHost(stream: Stream): string {
  return URL.canParse(stream.url) ? new URL(stream.url).host : ''
}

function isRateLimited(status: StreamTesterResult['status']): boolean {
  return status.code.includes('HTTP_429')
}
