import type { NotifyChannelId, NotifyStatus, SourceId } from './types.js';

export const CHANNEL_LABELS: Record<NotifyChannelId, string> = {
  feishu: '飞书',
  bark: 'Bark',
  webhook: 'Webhook',
  dingtalk: '钉钉',
  telegram: 'Telegram',
};

export const PUSH_STATE_LABELS: Record<NotifyStatus, string> = {
  local: '站内',
  queued: '待推送',
  retrying: '等待重试',
  failed: '推送失败',
  sent: '已发送',
};

export interface NotifyFieldMeta {
  name: string;
  label: string;
  secret?: boolean;
  url?: boolean;
  placeholder?: string;
}

export interface NotifyFieldGroup {
  title?: string;
  fields: NotifyFieldMeta[];
}

export const NOTIFY_FIELD_GROUPS: Record<NotifyChannelId, NotifyFieldGroup[]> = {
  feishu: [
    {
      fields: [
        { name: 'webhook_url', label: '机器人 Webhook 地址', secret: true, placeholder: 'https://open.feishu.cn/...' },
        { name: 'signing_secret', label: '签名密钥（选填）', secret: true },
      ],
    },
  ],
  bark: [
    {
      fields: [
        { name: 'device_key', label: '设备密钥', secret: true },
        { name: 'server_url', label: 'Bark 服务器地址（选填）', placeholder: 'https://api.day.app', url: true },
      ],
    },
  ],
  webhook: [
    {
      fields: [
        { name: 'url', label: '接收地址', secret: true, placeholder: 'https://...' },
        { name: 'token', label: 'Bearer 令牌（选填）', secret: true },
      ],
    },
  ],
  dingtalk: [
    {
      title: '企业应用机器人',
      fields: [
        { name: 'client_id', label: 'Client ID（AppKey）' },
        { name: 'client_secret', label: 'Client Secret', secret: true },
        { name: 'robot_code', label: 'Robot Code（选填）', placeholder: '默认使用 Client ID' },
        { name: 'conversation_id', label: '群 OpenConversationId' },
      ],
    },
    {
      title: '群自定义机器人',
      fields: [
        { name: 'webhook_url', label: '机器人 Webhook 地址', secret: true, placeholder: 'https://oapi.dingtalk.com/...' },
        { name: 'signing_secret', label: '加签密钥（选填）', secret: true },
      ],
    },
  ],
  telegram: [
    {
      fields: [
        { name: 'bot_token', label: 'Bot Token', secret: true },
        { name: 'chat_id', label: 'Chat ID', placeholder: '例如 -1001234567890' },
        { name: 'api_base_url', label: 'Bot API 地址（选填）', placeholder: 'https://api.telegram.org', url: true },
      ],
    },
  ],
};

export const NOTIFY_CHANNEL_HELP: Partial<Record<NotifyChannelId, string>> = {
  dingtalk: '任选一种机器人。企业应用凭据齐全时优先使用企业应用机器人。',
  telegram: '服务器无法直连 Telegram 时，可填写自建的 HTTPS Bot API 中转地址。',
};

export interface SourceMeta {
  id: SourceId;
  group: 'flight' | 'rail';
  name: string;
  description: string;
  url: string;
}

export const SOURCE_META: SourceMeta[] = [
  {
    id: 'apish',
    group: 'flight',
    name: 'API.SH',
    description: 'Trip.com 含税票价',
    url: 'https://app.api.sh',
  },
  {
    id: 'serpapi',
    group: 'flight',
    name: 'SerpApi',
    description: 'Google Flights 多航司报价',
    url: 'https://serpapi.com/manage-api-key',
  },
  {
    id: 'daoyou',
    group: 'flight',
    name: '道友 API',
    description: '国航票价和税费',
    url: 'https://daoyouapi.com/doc/882',
  },
  {
    id: 'rail_juhe',
    group: 'rail',
    name: '聚合数据',
    description: '12306 查询异常时备用',
    url: 'https://www.juhe.cn/docs/api/id/817',
  },
];
