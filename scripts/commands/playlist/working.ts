import { setUniqueNames, sortPublicStreams } from '../../core/publicStreams'
import { PlaylistParser, StreamTester } from '../../core'
import { PUBLIC_DIR, STREAMS_DIR } from '../../constants'
import { Logger, Collection } from '@freearhey/core'
import { program, OptionValues } from 'commander'
import { Storage } from '@freearhey/storage-js'
import { Playlist, Stream } from '../../models'
import { loadData, data } from '../../api'
import * as sdk from '@iptv-org/sdk'
import cliProgress from 'cli-progress'
import { eachLimit } from 'async'

program
  .option('-l, --language <code>', 'ISO 639-3 code of the language', 'spa')
  .option('--locale <code>', 'Language of the channel categories (en or es)', 'en')
  .option(
    '-p, --parallel <number>',
    'Number of channels to test concurrently',
    (value: string) => parseInt(value),
    50
  )
  .option('-x, --proxy <url>', 'Use the specified proxy')
  .option(
    '-t, --timeout <number>',
    'The number of milliseconds before the test of a link will be aborted',
    (value: string) => parseInt(value),
    15000
  )
  .parse(process.argv)

const options: OptionValues = program.opts()

const logger = new Logger()
const tester = new StreamTester({ options })

async function main() {
  logger.info('loading data from api...')
  await loadData()
  data.locale = options.locale
  await data.i18n.changeLanguage(options.locale)

  const language = data.languages.first(
    (language: sdk.Models.Language) => language.code === options.language
  )
  if (!language) {
    logger.error(`There is no language with the code "${options.language}"`)
    process.exit(1)
  }

  logger.info('loading streams...')
  const streamsStorage = new Storage(STREAMS_DIR)
  const parser = new PlaylistParser({ storage: streamsStorage })
  let streams = await parser.parse(await streamsStorage.list('**/*.m3u'))
  setUniqueNames(streams)
  streams = sortPublicStreams(
    streams.filter(
      (stream: Stream) =>
        stream.hasChannel() && stream.hasFeed() && stream.isSFW() && stream.hasLanguage(language)
    )
  )

  const channels = new Map<string, Stream[]>()
  streams.forEach((stream: Stream) => {
    channels.set(stream.getId(), [...(channels.get(stream.getId()) || []), stream])
  })
  logger.info(`found ${streams.count()} links for ${channels.size} channels`)

  logger.info('testing links...')
  const working = new Map<string, Stream>()
  await findWorking(channels, working)

  // Some links fail only from time to time
  logger.info('testing the failed channels again...')
  await findWorking(channels, working)

  // Without this check, a network outage would replace a good playlist with an empty one
  if (!working.size) {
    logger.error('None of the links work, the playlist has not been saved')
    process.exit(1)
  }

  logger.info('saving...')
  const found = new Collection<Stream>()
  let replaced = 0
  for (const [streamId, links] of channels) {
    const stream = working.get(streamId)
    if (!stream) continue
    if (stream !== links[0]) replaced++

    stream.setGuides(data.guidesGroupedByStreamId.get(streamId) || [])
    const categories = stream.getCategories().map(category => category.name)
    if (categories.isNotEmpty()) stream.groupTitle = categories.sort().join(';')
    found.add(stream)
  }

  const filepath = `working/${language.code}.m3u`
  const playlist = new Playlist(found, { public: true, raw: false })
  await new Storage(PUBLIC_DIR).save(filepath, playlist.toString())

  logger.info(
    `saved ${working.size} of ${channels.size} channels to ${PUBLIC_DIR}/${filepath} (${replaced} with an alternative link)`
  )
  process.exit(0)
}

main()

async function findWorking(channels: Map<string, Stream[]>, working: Map<string, Stream>) {
  const failed = [...channels].filter(([streamId]) => !working.has(streamId))
  const progressBar = new cliProgress.SingleBar({
    clearOnComplete: true,
    format: '[{bar}] {percentage}% | {value}/{total}'
  })
  progressBar.start(failed.length, 0)
  await eachLimit(failed, options.parallel, async ([streamId, links]: [string, Stream[]]) => {
    for (const stream of links) {
      const result = await tester.test(stream)
      if (!result.status.ok) continue

      working.set(streamId, stream)
      break
    }
    progressBar.increment()
  })
  progressBar.stop()
}
