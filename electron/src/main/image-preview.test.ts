import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { mkdtemp, writeFile, mkdir, symlink, rm, open, unlink, chmod } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { imageInfo, imagePreview, imagePathForSystem, imagePreviewTestHooks } from './image-preview'
import { IMAGE_PREVIEW_MAX_BYTES, IMAGE_PREVIEW_MAX_PIXELS, SVG_PREVIEW_MAX_BYTES } from '../../../src/shared/image-preview'
import { pngHeader, gifFile, bmpHeader } from './image-test-files'

// What main will and will not read when the renderer sends it a path from a terminal link.

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

let dir: string
const p = (name: string) => join(dir, name)

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'operator-image-preview-'))
  await writeFile(p('shot.png'), PNG)
  await writeFile(p('Screen Shot (2).PNG'), PNG)
  await writeFile(p('notes.txt'), 'not an image')
  await writeFile(p('vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="2"/>')
  await mkdir(p('folder.png'))
  await symlink(p('notes.txt'), p('link-to-text.png'))
  await symlink(p('shot.png'), p('link-to-image.png'))
})
afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

// Review #6460 S2. The Artifacts list reads a thumbnail nobody clicked for, and says which
// folders the file may be in. The test's own folder is under the system's temporary folder,
// which is always allowed, so the tests name the temporary folders themselves.
describe('a read that names the folders the file has to be in', () => {
  let lane: string, elsewhere: string
  beforeAll(async () => {
    lane = p('lane'); elsewhere = p('elsewhere')
    await mkdir(lane); await mkdir(elsewhere)
    await writeFile(join(lane, 'inside.png'), PNG)
    await writeFile(join(elsewhere, 'private.png'), PNG)
    await symlink(join(elsewhere, 'private.png'), join(lane, 'link-out.png'))
    await symlink(elsewhere, join(lane, 'folder-link'))
    await symlink(join(lane, 'inside.png'), join(elsewhere, 'link-in.png'))
    imagePreviewTestHooks.tempFolders = []
  })
  afterAll(() => { imagePreviewTestHooks.tempFolders = undefined })

  it('reads a file in one of the folders', async () => {
    expect((await imagePreview(join(lane, 'inside.png'), undefined, undefined, [lane])).ok).toBe(true)
    expect((await imageInfo(join(lane, 'inside.png'), [elsewhere, lane])).ok).toBe(true)
  })

  it('refuses a link in the folder that points outside it, and a path through a linked folder', async () => {
    for (const path of [join(lane, 'link-out.png'), join(lane, 'folder-link', 'private.png'), join(lane, '..', 'elsewhere', 'private.png')]) {
      expect(await imagePreview(path, undefined, undefined, [lane]), path).toEqual({ ok: false, reason: 'outside', name: path.split('/').pop() })
      expect(await imageInfo(path, [lane]), path).toEqual({ ok: false, reason: 'outside', name: path.split('/').pop() })
    }
  })

  it('goes by what the path resolves to: a link outside that points in is read', async () => {
    expect((await imagePreview(join(elsewhere, 'link-in.png'), undefined, undefined, [lane])).ok).toBe(true)
  })

  it('a folder with the same beginning is another folder', async () => {
    await mkdir(p('lane-other'))
    await writeFile(join(p('lane-other'), 'x.png'), PNG)
    expect(await imageInfo(join(p('lane-other'), 'x.png'), [lane])).toMatchObject({ ok: false, reason: 'outside' })
  })

  it('a list that is not a short list of folders allows nothing', async () => {
    for (const within of [[], 'x', null, ['/'], [42], Array.from({ length: 9 }, () => lane)]) {
      expect(await imageInfo(join(lane, 'inside.png'), within), JSON.stringify(within)).toMatchObject({ ok: false, reason: 'outside' })
    }
  })

  it('the system\'s temporary folders are allowed without being named', async () => {
    imagePreviewTestHooks.tempFolders = undefined
    try { expect((await imageInfo(join(elsewhere, 'private.png'), [])).ok).toBe(true) } finally { imagePreviewTestHooks.tempFolders = [] }
  })

  it('a read that names no folders, which is a click, is as before', async () => {
    expect((await imagePreview(join(lane, 'link-out.png'))).ok).toBe(true)
    expect((await imageInfo(join(elsewhere, 'private.png'))).ok).toBe(true)
  })
})

describe('imagePreview', () => {
  it('returns a regular image file as a data URL with its name and size', async () => {
    const r = await imagePreview(p('shot.png'))
    expect(r).toEqual({ ok: true, name: 'shot.png', bytes: PNG.length, dataUrl: `data:image/png;base64,${PNG.toString('base64')}`, width: 1, height: 1, mtimeMs: expect.any(Number) })
  })

  it('accepts a name with spaces, parentheses and an upper-case extension', async () => {
    const r = await imagePreview(p('Screen Shot (2).PNG'))
    expect(r.ok).toBe(true)
  })

  it('gives an SVG its own MIME type', async () => {
    const r = await imagePreview(p('vector.svg'))
    expect(r.ok && r.dataUrl.startsWith('data:image/svg+xml;base64,')).toBe(true)
  })

  it('refuses a file without an image extension, and reads none of it', async () => {
    expect(await imagePreview(p('notes.txt'))).toEqual({ ok: false, reason: 'not-image', name: 'notes.txt' })
    expect(await imagePreview('/etc/passwd')).toEqual({ ok: false, reason: 'not-image', name: 'passwd' })
  })

  it('refuses a symlink with an image name that points at another kind of file', async () => {
    expect(await imagePreview(p('link-to-text.png'))).toEqual({ ok: false, reason: 'not-image', name: 'link-to-text.png' })
  })

  it('follows a symlink to an image', async () => {
    expect((await imagePreview(p('link-to-image.png'))).ok).toBe(true)
  })

  // Review #4814 L5: a thing that exists is not reported as missing.
  it('reports a directory with an image name as not an image', async () => {
    expect(await imagePreview(p('folder.png'))).toEqual({ ok: false, reason: 'not-image', name: 'folder.png' })
  })

  it.skipIf(process.getuid?.() === 0)('reports a file this user may not read as a permission refusal', async () => {
    await writeFile(p('locked.png'), PNG)
    await chmod(p('locked.png'), 0o000)
    try {
      expect(await imagePreview(p('locked.png'))).toEqual({ ok: false, reason: 'no-permission', name: 'locked.png' })
      expect(await imageInfo(p('locked.png'))).toEqual({ ok: false, reason: 'no-permission', name: 'locked.png' })
    } finally {
      await chmod(p('locked.png'), 0o644)
    }
  })

  it.skipIf(process.getuid?.() === 0)('reports a file in a folder this user may not enter as a permission refusal', async () => {
    await mkdir(p('locked-dir'))
    await writeFile(p('locked-dir/in.png'), PNG)
    await chmod(p('locked-dir'), 0o000)
    try {
      expect(await imagePreview(p('locked-dir/in.png'))).toEqual({ ok: false, reason: 'no-permission', name: 'in.png' })
    } finally {
      await chmod(p('locked-dir'), 0o755)
    }
  })

  // Review #4826 M2. With no size read, the pixel limit was skipped and the bytes were returned.
  it('refuses a raster file whose pixel size it cannot read, and returns none of it', async () => {
    await writeFile(p('text.png'), 'this is text, not a PNG')
    expect(await imagePreview(p('text.png'))).toEqual({ ok: false, reason: 'not-readable', name: 'text.png', bytes: 23 })
    await writeFile(p('cut.png'), PNG.subarray(0, 20))
    expect(await imagePreview(p('cut.png'))).toMatchObject({ ok: false, reason: 'not-readable' })
    await writeFile(p('empty.jpg'), '')
    expect(await imagePreview(p('empty.jpg'))).toMatchObject({ ok: false, reason: 'not-readable' })
  })

  // The three files measured in the review. Each was returned `ok`.
  it('refuses a GIF with a 1 x 1 screen and a 60000 x 60000 first frame as too many pixels', async () => {
    await writeFile(p('frame.gif'), gifFile({ screen: [1, 1], frame: [0, 0, 60000, 60000] }))
    const r = await imagePreview(p('frame.gif'))
    expect(r).toMatchObject({ ok: false, reason: 'too-many-pixels', width: 60000, height: 60000 })
    expect(r).not.toHaveProperty('dataUrl')
  })

  it('refuses a 65500 x 65500 JPEG with a stray byte between segments', async () => {
    const be16 = (n: number) => [(n >> 8) & 255, n & 255]
    const app0 = [0xff, 0xe0, ...be16(16), 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]
    const sof0 = [0xff, 0xc0, ...be16(11), 8, ...be16(65500), ...be16(65500), 1, 1, 0x11, 0]
    await writeFile(p('stray.jpg'), Uint8Array.from([0xff, 0xd8, ...app0, 0x00, ...sof0]))
    const r = await imagePreview(p('stray.jpg'))
    expect(r).toMatchObject({ ok: false, reason: 'not-readable', name: 'stray.jpg' })
    expect(r).not.toHaveProperty('dataUrl')
    // Without the stray byte the size is read, and it is over the limit.
    await writeFile(p('huge.jpg'), Uint8Array.from([0xff, 0xd8, ...app0, ...sof0]))
    expect(await imagePreview(p('huge.jpg'))).toMatchObject({ ok: false, reason: 'too-many-pixels', width: 65500, height: 65500 })
  })

  it('refuses a 30000 x 30000 BMP named .png', async () => {
    await writeFile(p('bitmap.png'), bmpHeader(30000, 30000))
    const r = await imagePreview(p('bitmap.png'))
    expect(r).toMatchObject({ ok: false, reason: 'not-readable', name: 'bitmap.png' })
    expect(r).not.toHaveProperty('dataUrl')
  })

  it('holds raster bytes under an .svg name to the pixel limit', async () => {
    await writeFile(p('raster.svg'), pngHeader(30000, 30000))
    expect(await imagePreview(p('raster.svg'))).toMatchObject({ ok: false, reason: 'too-many-pixels' })
  })

  // Review #4814 M2. Opening a pipe for reading waits for a writer; the read must not.
  it('refuses a named pipe with an image name at once, without waiting for a writer', async () => {
    execFileSync('mkfifo', [p('pipe.png')])
    const late = Symbol('late')
    try {
      const r = await Promise.race([
        imagePreview(p('pipe.png')),
        new Promise<typeof late>((res) => setTimeout(() => res(late), 1500)),
      ])
      expect(r).not.toBe(late)
      expect(r).toEqual({ ok: false, reason: 'not-image', name: 'pipe.png' })
      const info = await Promise.race([
        imageInfo(p('pipe.png')),
        new Promise<typeof late>((res) => setTimeout(() => res(late), 1500)),
      ])
      expect(info).toMatchObject({ ok: false })
    } finally {
      // Release a reader that is still waiting (the failing case), so no file thread stays held.
      for (let i = 0; i < 4; i++) {
        const w = await open(p('pipe.png'), constants.O_WRONLY | constants.O_NONBLOCK).catch(() => null)
        await w?.close()
      }
    }
  })

  it('reports a missing file as not found', async () => {
    expect(await imagePreview(p('gone.png'))).toEqual({ ok: false, reason: 'not-found', name: 'gone.png' })
  })

  it('refuses a relative path, an empty one, a NUL byte and a non-string', async () => {
    for (const bad of ['shot.png', './shot.png', '', `${p('shot.png')}\0.png`, null, 42, { path: p('shot.png') }]) {
      const r = await imagePreview(bad)
      expect(r.ok, String(bad)).toBe(false)
    }
  })

  it('refuses a file over the cap and says how large it is', async () => {
    const r = await imagePreview(p('shot.png'), PNG.length - 1)
    expect(r).toEqual({ ok: false, reason: 'too-large', name: 'shot.png', bytes: PNG.length, limit: PNG.length - 1 })
  })

  // Review #4814 M5. The byte cap is on the compressed file: this one is a few dozen bytes and
  // would decode to about 3.6 GB.
  it('refuses an image over the pixel limit, with its pixel size and none of its bytes', async () => {
    await writeFile(p('huge-pixels.png'), pngHeader(30000, 30000))
    const r = await imagePreview(p('huge-pixels.png'))
    expect(r).toEqual({ ok: false, reason: 'too-many-pixels', name: 'huge-pixels.png', bytes: 33, width: 30000, height: 30000 })
    expect(JSON.stringify(r)).not.toContain('base64')
  })

  it('accepts an image at the pixel limit and refuses one pixel row over it', async () => {
    await writeFile(p('at-limit.png'), pngHeader(10000, 10000))
    await writeFile(p('over-limit.png'), pngHeader(10000, 10001))
    expect(await imagePreview(p('at-limit.png'))).toMatchObject({ ok: true, width: 10000, height: 10000 })
    expect(await imagePreview(p('over-limit.png'))).toMatchObject({ ok: false, reason: 'too-many-pixels' })
  })

  it('the pixel limit is 100 million', () => {
    expect(IMAGE_PREVIEW_MAX_PIXELS).toBe(100_000_000)
  })

  it('gives an SVG a lower byte cap, and names it in the refusal', async () => {
    expect(SVG_PREVIEW_MAX_BYTES).toBe(2 * 1024 * 1024)
    const body = `<svg xmlns="http://www.w3.org/2000/svg">${'<g/>'.repeat(Math.ceil(SVG_PREVIEW_MAX_BYTES / 4))}</svg>`
    await writeFile(p('big.svg'), body)
    expect(await imagePreview(p('big.svg'))).toEqual({ ok: false, reason: 'too-large', name: 'big.svg', bytes: body.length, limit: SVG_PREVIEW_MAX_BYTES })
    // The same number of bytes in a raster file is under its cap.
    await writeFile(p('big.png'), Buffer.concat([pngHeader(4, 4), Buffer.alloc(body.length)]))
    expect((await imagePreview(p('big.png'))).ok).toBe(true)
  })

  it('the cap is 20 MB', () => {
    expect(IMAGE_PREVIEW_MAX_BYTES).toBe(20 * 1024 * 1024)
  })
})

describe('imageInfo', () => {
  it('gives the name and size without the bytes', async () => {
    const info = await imageInfo(p('shot.png'))
    expect(info).toEqual({ ok: true, name: 'shot.png', bytes: PNG.length, mtimeMs: expect.any(Number) })
    // The same modified time as the preview reports: the Artifacts list compares the two.
    const again = await imagePreview(p('shot.png'))
    expect(again.ok && info.ok && again.mtimeMs === info.mtimeMs).toBe(true)
  })

  it('refuses what imagePreview refuses', async () => {
    expect((await imageInfo(p('gone.png'))).ok).toBe(false)
    expect((await imageInfo(p('notes.txt'))).ok).toBe(false)
    expect((await imageInfo(p('link-to-text.png'))).ok).toBe(false)
    expect((await imageInfo(p('folder.png'))).ok).toBe(false)
  })
})

describe('imagePathForSystem', () => {
  it('gives the resolved path of an image file', async () => {
    const real = await imagePathForSystem(p('link-to-image.png'))
    expect(real?.endsWith('/shot.png')).toBe(true)
  })

  it('gives null for anything the checks refuse', async () => {
    for (const bad of [p('gone.png'), p('notes.txt'), p('link-to-text.png'), p('folder.png'), 'shot.png', null]) {
      expect(await imagePathForSystem(bad), String(bad)).toBeNull()
    }
  })
})

// Review #4814 L1. Resolving the path and opening the file are two steps. The hook runs between
// them, where a second process would act.
describe('a path changed between the check and the open', () => {
  afterEach(() => { delete imagePreviewTestHooks.afterResolve })

  it('an image swapped for a symlink to a text file returns none of the text', async () => {
    await writeFile(p('swap.png'), PNG)
    imagePreviewTestHooks.afterResolve = async () => {
      await unlink(p('swap.png'))
      await symlink(p('notes.txt'), p('swap.png'))
    }
    const r = await imagePreview(p('swap.png'))
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).not.toContain(Buffer.from('not an image').toString('base64'))
  })

  it('the same swap gives the system viewer no path', async () => {
    await writeFile(p('swap2.png'), PNG)
    imagePreviewTestHooks.afterResolve = async () => {
      await unlink(p('swap2.png'))
      await symlink(p('notes.txt'), p('swap2.png'))
    }
    expect(await imagePathForSystem(p('swap2.png'))).toBeNull()
  })

  it('a link repointed at a text file after it resolved to an image is refused', async () => {
    await symlink(p('shot.png'), p('repoint.png'))
    imagePreviewTestHooks.afterResolve = async () => {
      await unlink(p('repoint.png'))
      await symlink(p('notes.txt'), p('repoint.png'))
    }
    expect(await imagePreview(p('repoint.png'))).toEqual({ ok: false, reason: 'not-image', name: 'repoint.png' })
  })

  it('a link repointed at another image is refused: the file in hand is not the one the path names', async () => {
    await writeFile(p('other.png'), PNG)
    await symlink(p('shot.png'), p('repoint2.png'))
    imagePreviewTestHooks.afterResolve = async () => {
      await unlink(p('repoint2.png'))
      await symlink(p('other.png'), p('repoint2.png'))
    }
    expect(await imagePreview(p('repoint2.png'))).toEqual({ ok: false, reason: 'not-found', name: 'repoint2.png' })
  })

  it('with no change in between, the file is read as before', async () => {
    imagePreviewTestHooks.afterResolve = async () => {}
    expect((await imagePreview(p('link-to-image.png'))).ok).toBe(true)
    expect(await imagePathForSystem(p('link-to-image.png'))).toMatch(/shot\.png$/)
  })
})
