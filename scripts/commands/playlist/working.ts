import { setUniqueNames, sortPublicStreams } from '../../core/publicStreams'
import { PlaylistParser, StreamTester } from '../../core'
import { WorkingLinks } from '../../core/workingLinks'
import { PUBLIC_DIR, STREAMS_DIR } from '../../constants'
import { Logger, Collection } from '@freearhey/core'
import { program, OptionValues } from 'commander'
import { Storage } from '@freearhey/storage-js'
import { Playlist, Stream } from '../../models'
import { loadData, data } from '../../api'
import * as sdk from '@iptv-org/sdk'
import cliProgress from 'cli-progress'

program
  .option('-l, --language <code>', 'ISO 639-3 code of the language', 'spa')
  .option('--locale <code>', 'Language of the channel categories (en or es)', 'en')
  .option(
    '-p, --parallel <number>',
    'Number of channels to test concurrently',
    (value: string) => parseInt(value),
    50
  )
  .option(
    '-k, --keep-days <number>',
    'Number of days to keep a channel that has stopped working',
    (value: string) => parseInt(value),
    3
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

// The last working link of each channel and the date it was tested
type History = Record<string, { url: string; date: string }>

const DAY = 24 * 60 * 60 * 1000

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

  const working = await findWorking(channels)

  // Without this check, a network outage would replace a good playlist with an empty one
  if (!working.size) {
    logger.error('None of the links work, the playlist has not been saved')
    process.exit(1)
  }

  logger.info('saving...')
  const publicStorage = new Storage(PUBLIC_DIR)
  const historyPath = `working/${language.code}.json`
  const previous = await loadHistory(publicStorage, historyPath)
  const history: History = {}
  const now = new Date()
  const found = new Collection<Stream>()
  let replaced = 0
  for (const [streamId, links] of channels) {
    let stream = working.get(streamId)
    if (stream) {
      history[streamId] = { url: stream.url, date: now.toISOString() }
      if (stream !== links[0]) replaced++
    } else {
      const last = previous[streamId]
      if (!last || now.getTime() - Date.parse(last.date) > options.keepDays * DAY) continue

      stream = links.find((link: Stream) => link.url === last.url)
      if (!stream) continue
      history[streamId] = last
    }

    stream.setGuides(data.guidesGroupedByStreamId.get(streamId) || [])
    const categories = stream.getCategories().map(category => category.name)
    if (categories.isNotEmpty()) stream.groupTitle = categories.sort().join(';')
    found.add(stream)
  }

  const filepath = `working/${language.code}.m3u`
  const playlist = new Playlist(found, { public: true, raw: false })
  await publicStorage.save(filepath, playlist.toString())
  await publicStorage.save(historyPath, JSON.stringify(history, null, 2))

  logger.info(
    `saved ${found.count()} of ${channels.size} channels to ${PUBLIC_DIR}/${filepath} (${replaced} with an alternative link, ${found.count() - working.size} kept from the last ${options.keepDays} days)`
  )
  process.exit(0)
}

main()

async function findWorking(channels: Map<string, Stream[]>): Promise<Map<string, Stream>> {
  const progressBar = new cliProgress.SingleBar({
    clearOnComplete: true,
    format: '[{bar}] {percentage}% | {value}/{total}'
  })

  return new WorkingLinks({
    tester,
    parallel: options.parallel,
    onPass: total => {
      logger.info(`testing ${total} channels...`)
      progressBar.start(total, 0)
    },
    onTested: () => progressBar.increment(),
    onPassEnd: () => progressBar.stop()
  }).find(channels)
}

async function loadHistory(storage: Storage, filepath: string): Promise<History> {
  if (!(await storage.exists(filepath))) return {}

  try {
    return JSON.parse(await storage.load(filepath))
  } catch {
    logger.warn(`"${filepath}" is damaged and will be created again`)
    return {}
  }
}
