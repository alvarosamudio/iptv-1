import { Collection } from '@freearhey/core'
import { Stream } from '../models'

// Marks the streams whose channel name is used in one country only
export function setUniqueNames(streams: Collection<Stream>) {
  const channelCountries = new Map<string | undefined, Set<string | undefined>>()
  streams.forEach((stream: Stream) => {
    const channel = stream.getChannel()
    if (!channelCountries.has(channel?.name)) {
      channelCountries.set(channel?.name, new Set())
    }
    channelCountries.get(channel?.name)!.add(channel?.getCountry()?.name)
  })
  for (const stream of streams.all()) {
    const countries = channelCountries.get(stream.getChannel()?.name)
    stream.hasUniqueName = countries ? countries.size === 1 : false
  }
}

// Among the links with the same stream ID, the preferred one comes first
export function sortPublicStreams(streams: Collection<Stream>): Collection<Stream> {
  return streams.sortBy(
    [
      (stream: Stream) => {
        const channel = stream.getChannel()
        return `${channel?.name} (${channel?.getCountry()?.name})`
      },
      (stream: Stream) => (stream.getFeed()?.is_main ? 1 : 0),
      (stream: Stream) => stream.getFeed()?.name,
      (stream: Stream) => (stream.isGeoBlocked ? -1 : 0),
      (stream: Stream) => (stream.isNot247 ? -1 : 0),
      (stream: Stream) => stream.getVerticalResolution()
    ],
    ['asc', 'desc', 'asc', 'desc', 'desc', 'desc']
  )
}
