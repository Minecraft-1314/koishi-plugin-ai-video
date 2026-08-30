import { Schema } from 'koishi'

type Infer<T> = T extends Schema<infer U> ? U : never

const defaultBodyTemplate = {
  txt2videoBody: { model: '{model}', prompt: '{prompt}', height: 768, width: 1152, num_frames: 121, frame_rate: 24 },
  img2videoBody: { model: '{model}', prompt: '{prompt}', image: '{url}', height: 768, width: 1152, num_frames: 121, frame_rate: 24 },
  responseVideoPath: 'remixed_from_video_id',
  pollUrlTemplate: 'https://apihub.agnes-ai.com/agnesapi?video_id={task_id}',
  taskIdPath: 'video_id',
}

const flatBodyTemplate = {
  txt2videoBody: { model: '{model}', prompt: '{prompt}', duration: '{duration}', size: '{size}' },
  img2videoBody: { model: '{model}', prompt: '{prompt}', duration: '{duration}', size: '{size}', image_url: '{url}' },
  responseVideoPath: 'video_url',
  pollUrlTemplate: '',
  taskIdPath: '',
}

const chatBodyTemplate = {
  txt2videoBody: { model: '{model}', messages: [{ role: 'user', content: '{prompt}' }], duration: '{duration}', size: '{size}' },
  img2videoBody: {
    model: '{model}',
    messages: [{ role: 'user', content: [
      { type: 'text', text: '{prompt}' },
      { type: 'image_url', image_url: { url: '{url}' } },
    ] }],
    duration: '{duration}',
    size: '{size}',
  },
  responseVideoPath: 'data[0].url',
  pollUrlTemplate: '',
  taskIdPath: '',
}

const apiEntrySchema = Schema.object({
  enable: Schema.boolean().default(true).description('启用'),
  adapterType: Schema.union([
    Schema.const('').description('自动'),
    Schema.const('chat').description('Chat格式'),
    Schema.const('flat').description('平铺格式'),
  ]).default('').description('接口类型（bodyTemplate 为空时生效）'),
  endpoint: Schema.string().default('https://apihub.agnes-ai.com/v1/videos').description('端点'),
  apiKey: Schema.string().role('secret').default('').description('密钥'),
  model: Schema.string().default('agnes-video-v2.0').description('模型'),
  img2videoModel: Schema.string().default('').description('图生视频模型'),
  videoDuration: Schema.number().default(0).description('默认视频时长（秒）'),
  videoResolution: Schema.string().default('').description('默认视频分辨率（宽x高）'),
  txt2videoPrompt: Schema.string().default('').description('文生视频模板'),
  img2videoPrompt: Schema.string().default('').description('图生视频模板'),
  customHeaders: Schema.string().role('textarea')
    .default('{"Authorization":"Bearer {apiKey}","Content-Type":"application/json"}')
    .description('自定义请求头（JSON）'),
  bodyTemplate: Schema.string().role('textarea')
    .default(JSON.stringify(defaultBodyTemplate, null, 2))
    .description('自定义请求体（JSON），留空则按 adapterType 使用内置模板'),
})

export const Config = Schema.intersect([
  Schema.object({
    debug: Schema.boolean().default(false).description('开启调试模式'),
    timeout: Schema.number().default(600000).description('超时时间（毫秒）'),
    rateLimit: Schema.number().min(0).default(50).description('每小时调用次数上限（0 为不限制）'),
    maxVideos: Schema.number().min(1).max(10).default(1).description('单次生成最多视频数量'),
    videoDuration: Schema.number().default(5).description('默认视频时长（秒）'),
    videoResolution: Schema.string().default('1024x576').description('默认视频分辨率（宽x高）'),
    enableForward: Schema.boolean().default(true).description('多视频合并转发'),
    enableTxt2Video: Schema.boolean().default(true).description('启用文生视频'),
    enableImg2Video: Schema.boolean().default(true).description('启用图生视频'),
    videoSendMode: Schema.union([
      Schema.const('video').description('仅视频'),
      Schema.const('url').description('仅链接'),
      Schema.const('both').description('视频+链接'),
    ]).default('video').description('发送方式'),
    pollEnabled: Schema.boolean().default(false).description('启用异步轮询'),
    pollInterval: Schema.number().min(200).default(3000).description('轮询间隔（毫秒）'),
    pollTimeout: Schema.number().default(600000).description('轮询超时（毫秒）'),
    collectTimeout: Schema.number().min(5).default(120).description('收集模式超时（秒）'),
    imageUploadWaitTime: Schema.number().min(0).step(1).default(10).description('图片上传后等待时间（秒，最小为0）'),
  }).description('基本设置'),

  Schema.object({
    imageCompression: Schema.object({
      enable: Schema.boolean().default(false).description('启用图片压缩'),
      maxWidth: Schema.number().default(1024).description('最大宽度'),
      maxHeight: Schema.number().default(1024).description('最大高度'),
      quality: Schema.number().default(80).description('压缩质量(0-100)'),
    }).description('图片压缩设置'),
    imageInputAsBase64: Schema.boolean().default(false).description('图生视频输入转为Base64'),
    presetPrompts: Schema.array(Schema.object({
      name: Schema.string().required().description('预设名称'),
      keywords: Schema.array(String).default([]).description('触发关键词'),
      template: Schema.string().default('{prompt}').description('提示词模板，支持 {prompt} {keyword}'),
    })).default([]).description('预置提示词列表'),
  }).description('扩展功能'),

  Schema.object({
    apiStrategy: Schema.union([
      Schema.const('sequence').description('顺序'),
      Schema.const('roundrobin').description('轮询'),
    ]).default('roundrobin').description('调度策略'),
    primaryApiList: Schema.array(apiEntrySchema).default([]).description('主模型API列表'),
  }).description('主模型设置'),

  Schema.object({
    secondaryApi: Schema.object({
      enable: Schema.boolean().default(false).description('启用副模型'),
      strategy: Schema.union([
        Schema.const('sequence').description('顺序'),
        Schema.const('roundrobin').description('轮询'),
      ]).default('roundrobin').description('调度策略'),
      list: Schema.array(apiEntrySchema).default([]).description('副模型API列表（留空则使用主模型列表）'),
    }).description('副模型配置（启用后 video2 使用此配置）'),
  }).description('副模型设置'),

  Schema.object({
    proxyEnabled: Schema.boolean().default(false).description('启用代理'),
    proxyProtocol: Schema.union([Schema.const('http'), Schema.const('https')]).default('http').description('代理协议'),
    proxyHost: Schema.string().default('').description('代理主机地址'),
    proxyPort: Schema.number().default(8080).description('代理端口'),
    proxyAuth: Schema.boolean().default(false).description('启用代理认证'),
    proxyUsername: Schema.string().default('').description('代理用户名'),
    proxyPassword: Schema.string().role('secret').default('').description('代理密码'),
  }).description('代理设置'),

  Schema.object({
    messages: Schema.object({
      generating: Schema.string().default('视频生成中，请耐心等待...').description('生成中提示'),
      enterCollect: Schema.string().default('已进入收集模式，请继续发送图片/文字。发送「开始」触发生成，发送「取消」退出。当前已收集: 0 张图片, 0 段文字。发送「预览」查看当前内容').description('进入收集模式提示'),
      alreadyCollect: Schema.string().default('你已在收集模式中').description('重复进入收集提示'),
      collectUpdate: Schema.string().default('当前已收集: {images} 张图片, 文字已更新').description('收集更新提示'),
      imageUpdate: Schema.string().default('当前已收集: {images} 张图片').description('图片更新提示'),
      collectTimeout: Schema.string().default('收集超时，已自动退出').description('收集超时提示'),
      empty: Schema.string().default('[提示] 请输入提示词或上传图片').description('空输入提示'),
      noApi: Schema.string().default('[提示] 未配置可用API').description('无API提示'),
      fail: Schema.string().default('[提示] 视频生成失败').description('生成失败提示'),
      noContent: Schema.string().default('（未返回任何视频内容）').description('无内容提示'),
      templateError: Schema.string().default('（模板配置错误）').description('模板错误提示'),
      txt2videoDisabled: Schema.string().default('[提示] 文生视频功能未启用').description('文生视频禁用提示'),
      img2videoDisabled: Schema.string().default('[提示] 图生视频功能未启用').description('图生视频禁用提示'),
      rateLimit: Schema.string().default('[提示] 调用次数已达上限').description('频率限制提示'),
      needAssets: Schema.string().default('[提示] 图生视频需要正确配置 assets 服务').description('需要Assets提示'),
      noLastTask: Schema.string().default('没有上一次记录，无法重绘').description('无上一次任务提示'),
      redrawing: Schema.string().default('正在重绘上一次文生视频...').description('重绘中文生视频提示'),
      redrawImg2Video: Schema.string().default('[提示] 重绘仅支持文生视频').description('重绘图生视频提示'),
      cancelCollect: Schema.string().default('已取消收集模式').description('取消收集提示'),
      pollWaiting: Schema.string().default('视频生成中（异步轮询），请稍后...').description('轮询等待提示'),
      preview: Schema.string().default('当前提示词：{prompt}\n当前图片数量：{images}').description('预览信息'),
    }).description('消息文本'),
  }).description('消息文本'),
])

export type PluginConfig = Infer<typeof Config>

export interface ApiEntryConfig {
  enable?: boolean
  adapterType?: string
  endpoint?: string
  apiKey?: string
  model?: string
  img2videoModel?: string
  videoDuration?: number
  videoResolution?: string
  txt2videoPrompt?: string
  img2videoPrompt?: string
  customHeaders?: string
  bodyTemplate?: string
}

export { defaultBodyTemplate, flatBodyTemplate, chatBodyTemplate }
