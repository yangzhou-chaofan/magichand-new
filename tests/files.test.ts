import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FILE_PREVIEW_LIMIT,
  defaultFileRoots,
  detectCsvDelimiter,
  fileKindFor,
  parseDelimited,
  rawContentType,
  readCsvTablePage,
  readFilePreview,
  resolveWorkspaceFile,
} from '../server/files'
import { fileLinkPath, fileRawUrl, resolveFileLink } from '../src/lib/file-links'

const tempDirs: string[] = []

function tempDir(prefix = 'magichand-files-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('fileLinkPath', () => {
  it('recognizes workspace and relative file links', () => {
    expect(fileLinkPath('/workspace/docs/guide.md')).toBe('/workspace/docs/guide.md')
    expect(fileLinkPath('docs/guide.md')).toBe('docs/guide.md')
    expect(fileLinkPath('./notes.md?x=1#top')).toBe('./notes.md')
    expect(fileLinkPath('/workspace/a%20b.txt')).toBe('/workspace/a b.txt')
  })

  it('leaves external links, anchors and app routes alone', () => {
    expect(fileLinkPath('https://example.com/a')).toBeNull()
    expect(fileLinkPath('mailto:a@b.c')).toBeNull()
    expect(fileLinkPath('//cdn.example.com/a.js')).toBeNull()
    expect(fileLinkPath('#section')).toBeNull()
    expect(fileLinkPath('/api/state')).toBeNull()
    expect(fileLinkPath('/__gate')).toBeNull()
    expect(fileLinkPath(undefined)).toBeNull()
  })

  it('builds a raw endpoint URL', () => {
    expect(fileRawUrl('/workspace/a b.md')).toBe('/api/files/raw?path=%2Fworkspace%2Fa%20b.md')
  })

  it('resolves relative links inside previewed files', () => {
    expect(resolveFileLink('/workspace/docs/guide.md', 'other.md')).toBe('/workspace/docs/other.md')
    expect(resolveFileLink('/workspace/docs/guide.md', '../README.md')).toBe('/workspace/README.md')
    expect(resolveFileLink('/workspace/docs/guide.md', '/workspace/root.md')).toBe('/workspace/root.md')
  })
})

describe('resolveWorkspaceFile', () => {
  it('resolves paths inside the allowed roots', () => {
    const root = tempDir()
    const file = path.join(root, 'docs', 'guide.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '# Guide\n')
    expect(resolveWorkspaceFile(file, [root])).toMatchObject({
      status: 'ok',
      logicalPath: file,
    })
    expect(resolveWorkspaceFile('docs/guide.md', [root])).toMatchObject({
      status: 'ok',
      logicalPath: file,
    })
    // Project-root style link.
    expect(resolveWorkspaceFile('/docs/guide.md', [root])).toMatchObject({
      status: 'ok',
      logicalPath: file,
    })
  })

  it('rejects traversal, outside paths and escaping symlinks', () => {
    const root = tempDir()
    const outside = tempDir()
    fs.writeFileSync(path.join(root, 'inside.txt'), 'ok')
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'))
    expect(resolveWorkspaceFile('../outside/secret.txt', [root]).status).not.toBe('ok')
    expect(resolveWorkspaceFile('/etc/passwd', [root]).status).not.toBe('ok')
    expect(resolveWorkspaceFile('escape.txt', [root]).status).not.toBe('ok')
  })

  it('finds files under any allowed root', () => {
    const repo = tempDir()
    const workspace = tempDir()
    const file = path.join(workspace, 'shared.md')
    fs.writeFileSync(file, 'shared')
    expect(resolveWorkspaceFile(file, [repo, workspace])).toMatchObject({
      status: 'ok',
      logicalPath: file,
    })
  })
})

describe('defaultFileRoots', () => {
  it('adds the sandbox workspace root for nested projects', () => {
    const roots = defaultFileRoots('/workspace/project/app', '')
    expect(roots).toContain('/workspace')
    expect(roots).toContain('/workspace/project/app')
  })

  it('keeps other roots and appends configured roots', () => {
    const roots = defaultFileRoots('/tmp/project', '/srv/one:/srv/two')
    expect(roots).toContain('/tmp/project')
    expect(roots).not.toContain('/workspace')
    expect(roots).toContain('/srv/one')
    expect(roots).toContain('/srv/two')
  })
})

describe('readFilePreview', () => {
  it('reads markdown, text, binary and directory previews', async () => {
    const root = tempDir()
    const markdown = path.join(root, 'notes.md')
    const text = path.join(root, 'data.json')
    const binary = path.join(root, 'blob.bin')
    const image = path.join(root, 'photo.jpg')
    fs.writeFileSync(markdown, '# Hello\n\n[link](docs/a.md)\n')
    fs.writeFileSync(text, '{"a":1}\n')
    fs.writeFileSync(binary, Buffer.from([0, 1, 2, 3, 0, 255]))
    fs.writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff]))
    fs.mkdirSync(path.join(root, 'docs'))

    const md = await readFilePreview(markdown)
    expect(md.kind).toBe('markdown')
    expect(md.content).toContain('# Hello')
    expect(md.rawUrl).toBe(fileRawUrl(markdown))
    expect(md.downloadUrl).toContain('download=1')

    expect((await readFilePreview(text)).kind).toBe('text')
    expect((await readFilePreview(binary)).kind).toBe('binary')
    expect((await readFilePreview(image)).kind).toBe('image')

    const dir = await readFilePreview(root)
    expect(dir.kind).toBe('directory')
    expect(dir.entries?.map((entry) => entry.name)).toContain('docs')
    expect(dir.entries?.[0]).toMatchObject({ name: 'docs', kind: 'directory' })
  })

  it('truncates long text previews', async () => {
    const root = tempDir()
    const file = path.join(root, 'big.txt')
    fs.writeFileSync(file, 'a'.repeat(FILE_PREVIEW_LIMIT + 100))
    const preview = await readFilePreview(file)
    expect(preview.kind).toBe('text')
    expect(preview.truncated).toBe(true)
    expect(preview.content?.length).toBe(FILE_PREVIEW_LIMIT)
  })

  it('treats extensionless text as text and unknown as binary', async () => {
    const root = tempDir()
    const text = path.join(root, 'README')
    const binary = path.join(root, 'blob.dat')
    fs.writeFileSync(text, 'plain words')
    fs.writeFileSync(binary, Buffer.from([0, 1, 2, 3]))
    expect((await readFilePreview(text)).kind).toBe('text')
    expect((await readFilePreview(binary)).kind).toBe('binary')
  })
})

describe('CSV table browsing', () => {
  it('classifies csv, tsv and tab files as table previews', () => {
    expect(fileKindFor('/tmp/data.csv')).toBe('csv')
    expect(fileKindFor('/tmp/data.tsv')).toBe('csv')
    expect(fileKindFor('/tmp/data.tab')).toBe('csv')
    expect(rawContentType('/tmp/data.csv', 'csv')).toBe('text/csv; charset=utf-8')
    expect(rawContentType('/tmp/data.tsv', 'csv')).toBe('text/tab-separated-values; charset=utf-8')
  })

  it('detects delimiters and parses quoted, escaped and multiline cells', () => {
    expect(detectCsvDelimiter('name,score\nalice,1\nbob,2')).toBe(',')
    expect(detectCsvDelimiter('name\tscore\nalice\t1\nbob\t2')).toBe('\t')
    expect(detectCsvDelimiter('name;score\nalice;1\nbob;2')).toBe(';')
    const parsed = parseDelimited(
      '\ufeffname,note,score\r\n"Alice, A.","said ""hello""\nnext line",10\r\nBob,plain,2',
    )
    expect(parsed.delimiter).toBe(',')
    expect(parsed.rows).toEqual([
      ['name', 'note', 'score'],
      ['Alice, A.', 'said "hello"\nnext line', '10'],
      ['Bob', 'plain', '2'],
    ])
  })

  it('reads CSV preview metadata and pages/filters/sorts rows', async () => {
    const root = tempDir()
    const file = path.join(root, 'data.csv')
    fs.writeFileSync(
      file,
      ['name,score,lang', 'Alice,10,en', 'Bob,2,zh', 'Carol,33,ja', 'alina,7,en'].join('\n'),
    )
    const preview = await readFilePreview(file)
    expect(preview.kind).toBe('csv')
    expect(preview.table).toEqual({
      columns: ['name', 'score', 'lang'],
      rowCount: 4,
      delimiter: ',',
    })

    const firstPage = await readCsvTablePage(file, { offset: 0, limit: 2 })
    expect(firstPage.total).toBe(4)
    expect(firstPage.rows).toEqual([
      ['Alice', '10', 'en'],
      ['Bob', '2', 'zh'],
    ])

    const filtered = await readCsvTablePage(file, { search: 'ali', limit: 10 })
    expect(filtered.total).toBe(2)
    expect(filtered.rows.map((row) => row[0])).toEqual(['Alice', 'alina'])

    const sorted = await readCsvTablePage(file, {
      sortColumn: 1,
      sortDir: 'asc',
      limit: 10,
    })
    expect(sorted.rows.map((row) => row[1])).toEqual(['2', '7', '10', '33'])

    const secondPage = await readCsvTablePage(file, { offset: 2, limit: 2 })
    expect(secondPage.rows.map((row) => row[0])).toEqual(['Carol', 'alina'])
  })

  it('renders TSV files with their detected delimiter', async () => {
    const root = tempDir()
    const file = path.join(root, 'data.tsv')
    fs.writeFileSync(file, 'name\tscore\nAlice\t10\nBob\t2')
    const preview = await readFilePreview(file)
    expect(preview.kind).toBe('csv')
    expect(preview.table).toMatchObject({ columns: ['name', 'score'], rowCount: 2, delimiter: '\t' })
  })
})

describe('raw responses', () => {
  it('never serves HTML or SVG as active content', () => {
    expect(rawContentType('/x/page.html', fileKindFor('/x/page.html'))).toBe('text/plain; charset=utf-8')
    expect(rawContentType('/x/icon.svg', fileKindFor('/x/icon.svg'))).toBe('text/plain; charset=utf-8')
    expect(rawContentType('/x/pic.png', fileKindFor('/x/pic.png'))).toBe('image/png')
    expect(rawContentType('/x/doc.pdf', fileKindFor('/x/doc.pdf'))).toBe('application/pdf')
  })
})
