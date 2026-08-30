import { Logger } from 'koishi'
import type { PluginConfig } from '../config'
import { extractFileNameFromUrl } from '../utils'

const logger = new Logger('ai-video')

export interface CollectSession {
  prompt: string
  imageUrl: string
  timer: NodeJS.Timeout
  presetName?: string
  secondary: boolean
}

export class CollectManager {
  private cfg: PluginConfig
  private assets: any
  private sessions = new Map<string, CollectSession>()

  constructor(cfg: PluginConfig, assets: any) {
    this.cfg = cfg
    this.assets = assets
  }

  get(key: string): CollectSession | undefined {
    return this.sessions.get(key)
  }

  has(key: string): boolean {
    return this.sessions.has(key)
  }

  set(key: string, collect: CollectSession) {
    this.sessions.set(key, collect)
  }

  delete(key: string) {
    this.sessions.delete(key)
  }

  startTimer(
    key: string,
    collect: CollectSession,
    onTimeout: (key: string, collect: CollectSession) => void,
  ): NodeJS.Timeout {
    clearTimeout(collect.timer)
    collect.timer = setTimeout(() => {
      this.sessions.delete(key)
      onTimeout(key, collect)
    }, this.cfg.collectTimeout * 1000)
    return collect.timer
  }

  async uploadImage(src: string): Promise<string> {
    if (!this.assets) return ''
    try {
      const name = `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`
      const up = await this.assets.upload(src, name)
      if (/^https?:\/\//.test(up)) return up
      logger.warn('图片上传返回了非 HTTP 地址', up)
      return ''
    } catch (e) {
      logger.warn('图片上传失败', e instanceof Error ? e.message : String(e))
      return ''
    }
  }

  async cleanupImages(urls: string[]) {
    if (!this.assets) return
    for (const url of urls) {
      if (!/^https?:\/\//.test(url)) continue
      let deleted = false
      if (typeof this.assets.remove === 'function') {
        try {
          await this.assets.remove(url)
          deleted = true
        } catch (e) {
          logger.warn('assets.remove(url) 删除失败', url)
        }
      }
      if (!deleted && typeof this.assets.remove === 'function') {
        const fileName = extractFileNameFromUrl(url)
        if (fileName) {
          try {
            await this.assets.remove(fileName)
            deleted = true
          } catch (e) {
            logger.warn('assets.remove(fileName) 删除失败', fileName)
          }
        }
      }
      if (!deleted && typeof this.assets.delete === 'function') {
        try {
          await this.assets.delete(url)
          deleted = true
        } catch (e) {
          logger.warn('assets.delete(url) 删除失败', url)
        }
      }
      if (!deleted) logger.warn('未能删除临时图片，请手动清理', url)
    }
  }

  dispose() {
    for (const [, s] of this.sessions) clearTimeout(s.timer)
    this.sessions.clear()
  }
}
