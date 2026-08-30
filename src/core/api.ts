import { Logger } from 'koishi'
import axios from 'axios'
import { chatBodyTemplate, flatBodyTemplate } from '../config'
import type { ApiEntryConfig, PluginConfig } from '../config'
import {
  applyPresetPrompts,
  downloadAndCompress,
  findVideoUrl,
  getValueByPath,
  guessAdapterType,
  resolveTemplate,
  sanitizeForLog,
  sanitizePrompt,
  validateEndpoint,
} from '../utils'

const logger = new Logger('ai-video')

export interface ParsedApi {
  endpoint: string
  headers: Record<string, string>
  txt2videoBody: any
  img2videoBody: any
  responseVideoPath: string
  pollUrlTemplate: string
  taskIdPath: string
  method: string
  videoDuration: number
  videoResolution: string
  txt2videoPrompt: string
  img2videoPrompt: string
  model: string
  img2videoModel: string
  adapterType: 'chat' | 'flat'
}

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

export class ApiManager {
  private cfg: PluginConfig
  private primaryApis: ParsedApi[] = []
  private secondaryApis: ParsedApi[] = []
  private primaryIdx = 0
  private secondaryIdx = 0
  private timestamps: number[] = []

  constructor(cfg: PluginConfig) {
    this.cfg = cfg
    this.primaryApis = this.parseList(cfg.primaryApiList)
    const secondaryList = cfg.secondaryApi?.list?.length ? cfg.secondaryApi.list : cfg.primaryApiList
    this.secondaryApis = this.parseList(secondaryList)
  }

  private parseList(list: ApiEntryConfig[] | undefined): ParsedApi[] {
    if (!list || !list.length) return []
    const result: ParsedApi[] = []
    for (const entry of list) {
      if (!entry.enable) continue
      const parsed = this.parseEntry(entry)
      if (parsed) result.push(parsed)
    }
    return result
  }

  private parseEntry(entry: ApiEntryConfig): ParsedApi | null {
    if (!entry.endpoint) return null
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (entry.apiKey) headers['Authorization'] = `Bearer ${entry.apiKey}`
    if (entry.customHeaders) {
      try {
        const custom = JSON.parse(entry.customHeaders)
        for (const [k, v] of Object.entries(custom)) {
          headers[k] = typeof v === 'string' ? v.replace(/\{apiKey\}/g, entry.apiKey || '') : String(v)
        }
      } catch {
        logger.warn('customHeaders JSON 解析失败', entry.endpoint)
      }
    }
    const adapterType = entry.adapterType
      ? (entry.adapterType as 'chat' | 'flat')
      : guessAdapterType(entry.endpoint)

    let txt2videoBody: any
    let img2videoBody: any
    let responseVideoPath = ''
    let pollUrlTemplate = ''
    let taskIdPath = ''
    if (entry.bodyTemplate) {
      try {
        const tmpl = JSON.parse(entry.bodyTemplate)
        txt2videoBody = tmpl.txt2videoBody
        img2videoBody = tmpl.img2videoBody
        responseVideoPath = tmpl.responseVideoPath || ''
        pollUrlTemplate = tmpl.pollUrlTemplate || ''
        taskIdPath = tmpl.taskIdPath || ''
      } catch {
        logger.warn('bodyTemplate JSON 解析失败', entry.endpoint)
        return null
      }
    } else {
      const base = adapterType === 'chat' ? chatBodyTemplate : flatBodyTemplate
      txt2videoBody = base.txt2videoBody
      img2videoBody = base.img2videoBody
      responseVideoPath = base.responseVideoPath
      pollUrlTemplate = base.pollUrlTemplate
      taskIdPath = base.taskIdPath
    }

    return {
      endpoint: entry.endpoint,
      headers,
      txt2videoBody,
      img2videoBody,
      responseVideoPath,
      pollUrlTemplate,
      taskIdPath,
      method: 'POST',
      videoDuration: entry.videoDuration || 0,
      videoResolution: entry.videoResolution || '',
      txt2videoPrompt: entry.txt2videoPrompt || '',
      img2videoPrompt: entry.img2videoPrompt || '',
      model: entry.model || 'agnes-video-v2.0',
      img2videoModel: entry.img2videoModel || '',
      adapterType,
    }
  }

  getApi(secondary = false): ParsedApi | null {
    const list = secondary ? this.secondaryApis : this.primaryApis
    if (!list.length) return null
    if (secondary) {
      if ((this.cfg.secondaryApi?.strategy || 'roundrobin') === 'sequence') return list[0]
      const api = list[this.secondaryIdx % list.length]
      this.secondaryIdx++
      return api
    }
    if (this.cfg.apiStrategy === 'sequence') return list[0]
    const api = list[this.primaryIdx % list.length]
    this.primaryIdx++
    return api
  }

  checkRateLimit(): boolean {
    const limit = this.cfg.rateLimit
    if (limit <= 0) return true
    const window = Date.now() - 3600000
    let i = 0
    while (i < this.timestamps.length && this.timestamps[i] < window) i++
    if (i > 0) this.timestamps.splice(0, i)
    return this.timestamps.length < limit
  }

  recordCall() {
    this.timestamps.push(Date.now())
  }

  private async pollForResult(
    pollUrl: string,
    headers: Record<string, string>,
    interval: number,
    timeout: number,
  ): Promise<any> {
    const start = Date.now()
    while (Date.now() - start < timeout) {
      try {
        const res = await axios.get(pollUrl, { headers, timeout: 10000 })
        const status = getValueByPath(res.data, 'status')
        if (status === 'completed' || status === 'succeeded') return res.data
        if (status === 'failed' || status === 'error') throw new Error('Task failed')
        await sleep(interval)
      } catch (e) {
        if (e instanceof Error && e.message === 'Task failed') throw e
        await sleep(interval)
      }
    }
    throw new Error('Polling timeout')
  }

  async generate(
    api: ParsedApi,
    prompt: string,
    imageUrl: string,
    presetName: string | undefined,
    messages: Record<string, string>,
    send: (msg: any) => Promise<void>,
    proxyConfig?: any,
  ): Promise<string | null> {
    const isImg2Video = !!imageUrl
    const model = isImg2Video ? (api.img2videoModel || api.model) : api.model
    const duration = api.videoDuration || this.cfg.videoDuration || 5
    const resolution = api.videoResolution || this.cfg.videoResolution || '1024x576'
    const promptTemplate = isImg2Video ? api.img2videoPrompt : api.txt2videoPrompt

    let processedPrompt = applyPresetPrompts(sanitizePrompt(prompt), presetName, this.cfg.presetPrompts)
    let finalPrompt = processedPrompt
    if (promptTemplate) {
      finalPrompt = promptTemplate.replace(/\{prompt\}/g, () => processedPrompt).replace(/\{url\}/g, () => imageUrl)
    }

    let imageData: string | null = null
    if (isImg2Video) {
      if (this.cfg.imageInputAsBase64 && imageUrl) {
        imageData = (await downloadAndCompress(imageUrl, this.cfg, proxyConfig)) || imageUrl
      } else {
        imageData = imageUrl
      }
      if (imageData && !finalPrompt.includes(imageData)) {
        finalPrompt = finalPrompt ? `${finalPrompt} ${imageData}` : imageData
      }
    }

    const bodyTemplate = isImg2Video ? api.img2videoBody : api.txt2videoBody
    const vars: Record<string, any> = { model, prompt: finalPrompt, duration, size: resolution }
    if (isImg2Video) vars.url = imageData || imageUrl

    let body: any
    try {
      body = resolveTemplate(bodyTemplate, vars)
    } catch {
      await send(messages.fail + messages.templateError)
      return null
    }
    if (!validateEndpoint(api.endpoint)) {
      await send(messages.fail + '（端点无效）')
      return null
    }

    const sensitive = api.headers['Authorization']?.split(' ')[1] || ''
    if (this.cfg.debug) logger.info('API请求', JSON.stringify(sanitizeForLog(body, sensitive)))

    try {
      const config: any = {
        url: api.endpoint,
        method: api.method,
        headers: api.headers,
        data: body,
        timeout: this.cfg.timeout,
      }
      if (proxyConfig) config.proxy = proxyConfig
      let res = (await axios(config)).data
      if (this.cfg.pollEnabled && api.taskIdPath) {
        const taskId = getValueByPath(res, api.taskIdPath)
        if (taskId) {
          if (!api.pollUrlTemplate) {
            await send(messages.fail + '（未配置轮询地址）')
            return null
          }
          const pollUrl = api.pollUrlTemplate.replace('{task_id}', String(taskId))
          await send(messages.pollWaiting)
          res = await this.pollForResult(pollUrl, api.headers, this.cfg.pollInterval, this.cfg.pollTimeout)
        }
      }
      const videoUrl = getValueByPath(res, api.responseVideoPath) || findVideoUrl(res)
      return videoUrl || null
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error('视频生成失败', message)
      await send(messages.fail + ' [' + message.slice(0, 100) + ']')
      return null
    }
  }
}
