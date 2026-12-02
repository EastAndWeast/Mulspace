import { describe, expect, it } from 'vitest'
import {
  classifyAttachmentKind,
  formatAttachmentSize,
  MAX_AI_TEXT_CHARS,
  normalizeImageMime,
  truncateTextAttachment,
} from '../ai-attachments.js'

describe('ai-attachments helpers', () => {
  it('normalizes supported image MIME types and keeps SVG out of binary image handling', () => {
    expect(normalizeImageMime({ name: 'a.jpg', type: 'image/jpg' })).toBe('image/jpeg')
    expect(normalizeImageMime({ name: 'a.png', type: '' })).toBe('image/png')
    expect(normalizeImageMime({ name: 'a.webp', type: 'image/webp' })).toBe('image/webp')
    expect(normalizeImageMime({ name: 'a.gif', type: 'image/gif' })).toBe('image/gif')
    expect(normalizeImageMime({ name: 'vector.svg', type: 'image/svg+xml' })).toBeNull()
  })

  it('classifies image, text/code, and unsupported file formats accurately', () => {
    expect(classifyAttachmentKind({ name: 'screen.png', type: 'image/png' })).toEqual({
      kind: 'image',
      mimeType: 'image/png',
    })
    expect(classifyAttachmentKind({ name: 'vector.svg', type: 'image/svg+xml' })).toEqual({
      kind: 'text',
      mimeType: 'image/svg+xml',
    })
    expect(classifyAttachmentKind({ name: 'notes.md', type: '' })).toEqual({
      kind: 'text',
      mimeType: 'text/markdown',
    })
    expect(classifyAttachmentKind({ name: 'data.json', type: 'application/json' })).toEqual({
      kind: 'text',
      mimeType: 'application/json',
    })
    expect(classifyAttachmentKind({ name: 'main.py', type: '' })).toEqual({
      kind: 'text',
      mimeType: 'text/x-python',
    })
    expect(classifyAttachmentKind({ name: 'table.csv', type: '' })).toEqual({
      kind: 'text',
      mimeType: 'text/csv',
    })
    expect(classifyAttachmentKind({ name: 'archive.zip', type: 'application/zip' })).toBeNull()
    expect(classifyAttachmentKind({ name: 'doc.pdf', type: 'application/pdf' })).toBeNull()
  })

  it('formats sizes and truncates oversized text attachments', () => {
    expect(formatAttachmentSize(512)).toBe('512 B')
    expect(formatAttachmentSize(2048)).toBe('2.0 KB')
    expect(formatAttachmentSize(2.5 * 1024 * 1024)).toBe('2.5 MB')

    expect(truncateTextAttachment('hello', 10)).toEqual({
      textContent: 'hello',
      truncated: false,
    })
    const longText = 'x'.repeat(MAX_AI_TEXT_CHARS + 100)
    const truncated = truncateTextAttachment(longText)
    expect(truncated.truncated).toBe(true)
    expect(truncated.textContent.length).toBe(MAX_AI_TEXT_CHARS)
  })
})
