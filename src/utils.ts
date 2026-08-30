import { Logger } from 'koishi'
import axios from 'axios'

const logger = new Logger('ai-video')

let sharp: any
try { sharp = require('sharp') } catch {}

export function guessAdapterType(endpoint: string): 'chat' | 'flat' {
  try {
    const url = new URL(endpoint)
    const port = url.port
    if (port === '7860' || port === '5000' || port === '8888') return 'flat'
  } catch {}
  return 'chat'
}

export function getValueByPath(obj: any, path: string): any {
  if (!obj || !path) return undefined
  const keys = path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(k => k)
  let cur = obj
  for (const k of keys) {
    if (cur == null) return undefined
    cur = cur[/^\d+$/.test(k) ? parseInt(k) : k]
  }
  return cur
}

export function findVideoUrl(obj: any): string | null {
  if (!obj) return null
  if (typeof obj === 'string') {
    const t = obj.trim()
    if (/^https?:\/\/.+\.(mp4|mov|avi|webm|mkv)(\?.*)?$/i.test(t)) return t
    return null
  }
  if (Array.isArray(obj)) {
    for (const item of obj) { const f = findVideoUrl(item); if (f) return f }
  } else if (typeof obj === 'object') {
    for (const k of Object.keys(obj)) { const f = findVideoUrl(obj[k]); if (f) return f }
  }
  return null
}

export function validateEndpoint(url: string): boolean {
  try { const p = new URL(url); return p.protocol === 'http:' || p.protocol === 'https:' } catch { return false }
}

export function sanitizePrompt(prompt: string): string {
  return prompt
    .replace(/https?:\/\/[^\s]+/g, '')
    .replace(/\[CQ:[^\]]+\]/g, '')
    .replace(/<img[^>]*>/g, '')
    .trim()
}

export function extractFileNameFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    const parts = parsed.pathname.split('/')
    return parts[parts.length - 1] || null
  } catch { return null }
}

export function sanitizeForLog(obj: any, sensitive?: string): any {
  if (!sensitive) return obj
  try { return JSON.parse(JSON.stringify(obj).split(sensitive).join('***')) } catch { return obj }
}

export function applyPresetPrompts(prompt: string, presetName: string | undefined, presets: any[]): string {
  if (!prompt) return prompt
  if (presetName && presets) {
    const preset = presets.find(p => p.name === presetName)
    if (preset) {
      return preset.template.replace(/\{prompt\}/g, () => prompt).replace(/\{keyword\}/g, () => preset.keywords?.[0] || '')
    }
  }
  if (presets && presets.length) {
    for (const preset of presets) {
      if (preset.keywords?.length) {
        for (const kw of preset.keywords) {
          if (prompt.toLowerCase().includes(kw.toLowerCase())) {
            return preset.template.replace(/\{prompt\}/g, () => prompt).replace(/\{keyword\}/g, () => kw)
          }
        }
      }
    }
  }
  return prompt
}

export function compressImage(buffer: Buffer, cfg: any): Promise<Buffer> {
  if (!sharp || !cfg.imageCompression?.enable) return Promise.resolve(buffer)
  const { maxWidth, maxHeight, quality } = cfg.imageCompression
  return sharp(buffer)
    .resize({ width: maxWidth, height: maxHeight, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: quality || 80 })
    .toBuffer()
    .catch(() => buffer)
}

export function resolveTemplate(templateObj: any, vars: Record<string, any>): any {
  if (templateObj === null || templateObj === undefined) return templateObj
  if (typeof templateObj === 'string') {
    const match = templateObj.match(/^\{(\w+)\}$/)
    if (match && Object.prototype.hasOwnProperty.call(vars, match[1])) return vars[match[1]]
    return templateObj.replace(/\{(\w+)\}/g, (_, name) =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : `{${name}}`)
  }
  if (Array.isArray(templateObj)) return templateObj.map(item => resolveTemplate(item, vars))
  if (typeof templateObj === 'object') {
    const result: any = {}
    for (const key of Object.keys(templateObj)) result[key] = resolveTemplate(templateObj[key], vars)
    return result
  }
  return templateObj
}

export async function downloadAndCompress(url: string, cfg: any, proxyConfig?: any): Promise<string | null> {
  try {
    const opts: any = { responseType: 'arraybuffer', timeout: 30000 }
    if (proxyConfig) opts.proxy = proxyConfig
    const res = await axios.get(url, opts)
    let buffer = Buffer.from(res.data)
    const contentType = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'] : ''
    let mime = 'image/png'
    if (/^image\/[a-zA-Z0-9.+-]+/.test(contentType)) {
      mime = contentType.split(';')[0].trim()
    } else {
      const ext = url.replace(/[?#].*$/, '').split('.').pop()?.toLowerCase() || 'png'
      const mimeMap: Record<string, string> = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
        gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
        svg: 'image/svg+xml', ico: 'image/x-icon', tiff: 'image/tiff',
        tif: 'image/tiff', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif',
      }
      mime = mimeMap[ext] || 'image/png'
    }
    buffer = await compressImage(buffer, cfg)
    return `data:${mime};base64,${buffer.toString('base64')}`
  } catch (e) {
    logger.warn('下载或压缩图片失败', url)
    return null
  }
}

export function extractTextFromSession(session: any): string {
  let text = ''
  if (session.elements && Array.isArray(session.elements)) {
    const textParts: string[] = []
    for (const el of session.elements) {
      if (el.type === 'text') textParts.push(el.attrs?.content || '')
    }
    text = textParts.join(' ').trim()
  } else if (typeof session.content === 'string') {
    text = session.content
  }
  return sanitizePrompt(text)
}

export function buildProxyConfig(cfg: any): any | undefined {
  if (!cfg.proxyEnabled || !cfg.proxyHost) return undefined
  return {
    protocol: cfg.proxyProtocol,
    host: cfg.proxyHost,
    port: cfg.proxyPort,
    auth: cfg.proxyAuth && cfg.proxyUsername
      ? { username: cfg.proxyUsername, password: cfg.proxyPassword }
      : undefined,
  }
}