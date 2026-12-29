import { describe, beforeEach, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
import * as fs from 'fs-extra'

const ENV_VAR =
  'cross-env STREAMS_DIR=tests/__data__/input/playlist_working DATA_DIR=tests/__data__/input/data PUBLIC_DIR=tests/__data__/output/.gh-pages'
const OUTPUT_DIR = 'tests/__data__/output/.gh-pages/working'

beforeEach(() => {
  fs.emptyDirSync('tests/__data__/output')
})

describe('playlist:working', () => {
  it('uses the best working link of each channel in the selected language', () => {
    execSync(`${ENV_VAR} npm run playlist:working -- --language spa`, { encoding: 'utf8' })

    const playlist = fs.readFileSync(`${OUTPUT_DIR}/spa.m3u`, 'utf8')
    const links = playlist.split('\r\n').filter(line => line && !line.startsWith('#'))

    expect(links).toEqual(['https://example.com/working.m3u8'])
    expect(playlist).toContain('tvg-id="ATVPlus.pe@SD"')
  })

  it('keeps a channel that worked recently', () => {
    const run = (daysAgo: number) => {
      const date = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString()
      fs.outputJsonSync(`${OUTPUT_DIR}/fra.json`, {
        'France3.fr@SD': { url: 'https://example.com/broken.m3u8', date }
      })
      execSync(`${ENV_VAR} npm run playlist:working -- --language fra`, { encoding: 'utf8' })

      return fs.readFileSync(`${OUTPUT_DIR}/fra.m3u`, 'utf8').includes('France3.fr@SD')
    }

    expect(run(2)).toBe(true)
    expect(run(4)).toBe(false)
  })

  it('keeps the previous playlist if none of the links work', () => {
    fs.outputFileSync(`${OUTPUT_DIR}/cat.m3u`, 'previous')

    expect(() =>
      execSync(`${ENV_VAR} npm run playlist:working -- --language cat`, { stdio: 'pipe' })
    ).toThrow()
    expect(fs.readFileSync(`${OUTPUT_DIR}/cat.m3u`, 'utf8')).toBe('previous')
  })
})
