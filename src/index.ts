import { Logger, h } from 'koishi'
import { Config } from './config'
import type { PluginConfig } from './config'
import { zhCNLocale } from './locales'
import { ApiManager } from './core/api'
import { CollectManager } from './core/collect'
import type { CollectSession } from './core/collect'
import { buildProxyConfig, extractTextFromSession } from './utils'

export { Config }

export const name = 'ai-video'
export const inject = {
  optional: ['assets'],
}

const logger = new Logger('ai-video')

interface LastTask {
  prompt: string
  imageUrl: string
  isImg2Video: boolean
  model: string
}

const COMMAND_WORDS = new Set(['开始', 'start', '生成', '完成', 'done', 'video', 'video2', 'redraw'])

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

export function apply(ctx: any, cfg: PluginConfig) {
  const apiManager = new ApiManager(cfg)
  const collectManager = new CollectManager(cfg, (ctx as any).assets)
  const proxyConfig = buildProxyConfig(cfg)
  const lastTaskMap = new Map<string, LastTask>()

  ctx.i18n.define('zh-CN', zhCNLocale)
  ctx.on('dispose', () => collectManager.dispose())

  async function safeSend(session: any, msg: any) {
    try {
      await session.send(msg)
    } catch (e) {
      logger.error('发送失败', e instanceof Error ? e.message : String(e))
    }
  }

  async function sendSingleVideo(session: any, url: string) {
    const mode = cfg.videoSendMode
    if (mode === 'url') {
      await safeSend(session, url)
    } else {
      await safeSend(session, h('video', { src: url }))
      if (mode === 'both') await safeSend(session, url)
    }
  }

  function cleanupImages(urls: string[]) {
    return collectManager.cleanupImages(urls)
  }

  async function generateVideos(
    session: any,
    prompt: string,
    imageUrl: string,
    count: number,
    presetName?: string,
    secondary = false,
  ) {
    if (imageUrl && cfg.imageUploadWaitTime > 0) {
      await sleep(cfg.imageUploadWaitTime * 1000)
    }
    const send = (msg: any) => safeSend(session, msg)
    const videoUrls: string[] = []
    for (let i = 0; i < count; i++) {
      if (!apiManager.checkRateLimit()) {
        await send(cfg.messages.rateLimit)
        break
      }
      const api = apiManager.getApi(secondary)
      if (!api) {
        await send(cfg.messages.noApi)
        break
      }
      apiManager.recordCall()
      const url = await apiManager.generate(api, prompt, imageUrl, presetName, cfg.messages, send, proxyConfig)
      if (url) videoUrls.push(url)
      if (i < count - 1) await sleep(1000)
    }

    if (videoUrls.length === 0) {
      await send(cfg.messages.fail + cfg.messages.noContent)
    } else {
      if (videoUrls.length === 1 || !cfg.enableForward) {
        for (const url of videoUrls) await sendSingleVideo(session, url)
      } else {
        const children = videoUrls.map(url => h('message', {}, h('video', { src: url })))
        try {
          await send(h('message', { forward: true }, ...children))
        } catch {
          for (const url of videoUrls) await sendSingleVideo(session, url)
        }
      }
      const userId = `${session.guildId || 'private'}-${session.userId}`
      lastTaskMap.set(userId, { prompt, imageUrl, isImg2Video: !!imageUrl, model: 'multiple' })
    }

    if (imageUrl) await cleanupImages([imageUrl])
  }

  function beginCollect(
    session: any,
    key: string,
    prompt: string,
    imageUrl: string,
    presetName: string | undefined,
    secondary: boolean,
  ): CollectSession {
    const collect: CollectSession = { prompt, imageUrl, presetName, secondary, timer: null as any }
    collectManager.startTimer(key, collect, (k, c) => {
      safeSend(session, cfg.messages.collectTimeout)
      cleanupImages([c.imageUrl])
    })
    collectManager.set(key, collect)
    return collect
  }

  ctx.command('video [text]', 'AI视频生成（主模型）')
    .option('preset', '-p <preset:string>')
    .action(async ({ session, options }: any, text?: string) => {
      if (!session) return
      const preset = options?.preset || undefined
      const hasImage = h.select(session.elements, 'img').length > 0
      const prompt = extractTextFromSession(session)
      const key = `${session.guildId || 'private'}-${session.userId}`

      if (collectManager.has(key)) return safeSend(session, cfg.messages.alreadyCollect)
      if (!hasImage && !cfg.enableTxt2Video) return safeSend(session, cfg.messages.txt2videoDisabled)
      if (hasImage && !cfg.enableImg2Video) return safeSend(session, cfg.messages.img2videoDisabled)

      let imageUrl = ''
      if (hasImage) {
        imageUrl = await collectManager.uploadImage(h.select(session.elements, 'img')[0].attrs.src)
        if (!imageUrl) return safeSend(session, cfg.messages.needAssets)
      }

      if (preset && prompt) {
        await safeSend(session, cfg.messages.generating)
        return generateVideos(session, prompt, imageUrl, cfg.maxVideos, preset, false)
      }

      beginCollect(session, key, prompt, imageUrl, preset, false)
      await safeSend(session, cfg.messages.enterCollect)
    })

  ctx.command('video2 [text]', '使用副模型生成视频')
    .option('preset', '-p <preset:string>')
    .action(async ({ session, options }: any, text?: string) => {
      if (!session) return
      const preset = options?.preset || undefined
      const hasImage = h.select(session.elements, 'img').length > 0
      const prompt = extractTextFromSession(session)
      const key = `${session.guildId || 'private'}-${session.userId}`

      if (collectManager.has(key)) return safeSend(session, cfg.messages.alreadyCollect)
      if (!hasImage && !cfg.enableTxt2Video) return safeSend(session, cfg.messages.txt2videoDisabled)
      if (hasImage && !cfg.enableImg2Video) return safeSend(session, cfg.messages.img2videoDisabled)

      let imageUrl = ''
      if (hasImage) {
        imageUrl = await collectManager.uploadImage(h.select(session.elements, 'img')[0].attrs.src)
        if (!imageUrl) return safeSend(session, cfg.messages.needAssets)
      }

      if (preset && prompt) {
        await safeSend(session, cfg.messages.generating)
        return generateVideos(session, prompt, imageUrl, cfg.maxVideos, preset, true)
      }

      beginCollect(session, key, prompt, imageUrl, preset, true)
      await safeSend(session, cfg.messages.enterCollect)
    })

  ctx.on('message', async (session: any) => {
    if (!session || !session.elements) return
    if (session.command) return
    const key = `${session.guildId || 'private'}-${session.userId}`
    const collect = collectManager.get(key)
    if (!collect) return

    const text = extractTextFromSession(session)
    const imgs = h.select(session.elements, 'img')

    if (text === '取消' || text === 'cancel') {
      clearTimeout(collect.timer)
      collectManager.delete(key)
      if (collect.imageUrl) await cleanupImages([collect.imageUrl])
      return safeSend(session, cfg.messages.cancelCollect)
    }

    if (text === '预览' || text === '查看') {
      const previewText = cfg.messages.preview
        .replace(/\{prompt\}/g, () => collect.prompt || '（空）')
        .replace(/\{images\}/g, () => collect.imageUrl ? '1' : '0')
      const messageContent: any[] = [h('text', { content: previewText })]
      if (collect.imageUrl) messageContent.push(h('img', { src: collect.imageUrl }))
      await safeSend(session, h('message', {}, ...messageContent))
      return
    }

    let textUpdated = false
    let imageUpdated = false

    if (imgs.length > 0 && !collect.imageUrl) {
      const url = await collectManager.uploadImage(imgs[0].attrs.src)
      if (url) {
        collect.imageUrl = url
        imageUpdated = true
      } else {
        await safeSend(session, cfg.messages.needAssets)
      }
    }

    if (text && !COMMAND_WORDS.has(text)) {
      collect.prompt = collect.prompt ? collect.prompt + ' ' + text : text
      textUpdated = true
    }

    const onTimeout = (k: string, c: CollectSession) => {
      safeSend(session, cfg.messages.collectTimeout)
      cleanupImages([c.imageUrl])
    }

    if (textUpdated) {
      collectManager.startTimer(key, collect, onTimeout)
      await safeSend(session, cfg.messages.collectUpdate.replace(/\{images\}/g, () => collect.imageUrl ? '1' : '0'))
    } else if (imageUpdated) {
      collectManager.startTimer(key, collect, onTimeout)
      await safeSend(session, cfg.messages.imageUpdate.replace(/\{images\}/g, () => collect.imageUrl ? '1' : '0'))
    }

    if (text === '开始' || text === 'start' || text === '生成' || text === '完成' || text === 'done') {
      clearTimeout(collect.timer)
      collectManager.delete(key)
      if (!collect.prompt && !collect.imageUrl) return safeSend(session, cfg.messages.empty)
      if (!cfg.enableTxt2Video && !collect.imageUrl) return safeSend(session, cfg.messages.txt2videoDisabled)
      if (!cfg.enableImg2Video && collect.imageUrl) return safeSend(session, cfg.messages.img2videoDisabled)

      await safeSend(session, cfg.messages.generating)
      return generateVideos(session, collect.prompt || '默认', collect.imageUrl, cfg.maxVideos, collect.presetName, collect.secondary)
    }
  })

  ctx.command('redraw', '重绘上一次文生视频')
    .action(async ({ session }: any) => {
      if (!session) return
      const last = lastTaskMap.get(`${session.guildId || 'private'}-${session.userId}`)
      if (!last) return safeSend(session, cfg.messages.noLastTask)
      if (last.isImg2Video) return safeSend(session, cfg.messages.redrawImg2Video)
      await safeSend(session, cfg.messages.redrawing)
      return generateVideos(session, last.prompt, '', cfg.maxVideos)
    })
}
