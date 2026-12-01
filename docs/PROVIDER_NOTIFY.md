# 配置票价推送

在后台的「推送设置」配置并启用至少一个渠道。多个渠道启用后，日报按设置的顺序投递，直到有一个渠道接受。单独测试时只向选定的渠道发送。后台保留完整查询结果。

部署时也可用 `.env` 预置渠道。后台保存的设置优先。默认顺序为飞书、Bark、通用 Webhook、钉钉和 Telegram。

| 渠道 | 环境变量 | 配置方式 |
|---|---|---|
| 飞书自定义机器人 | `FEISHU_WEBHOOK_URL` | 在飞书群的 **设置 → 群机器人 → 添加机器人 → 自定义机器人** 中创建，填入生成的 Webhook 地址。 |
| 飞书签名校验 | `FEISHU_SIGNING_SECRET` | 在机器人安全设置中启用签名校验，填入复制的密钥。 |
| Bark | `BARK_DEVICE_KEY` | 在 iPhone 上安装 Bark，将应用提供的推送 Key 填入。 |
| 自建 Bark | `BARK_SERVER_URL` | 默认 `https://api.day.app`。使用自建 Bark Server 时填写服务的基础地址，程序会追加 `/push`。 |
| 自定义接收服务 | `NOTIFY_WEBHOOK_URL` | 填入允许接收 `POST` 的地址。 |
| 自定义服务身份验证 | `NOTIFY_WEBHOOK_TOKEN` | 可选。程序通过 `Authorization: Bearer <token>` 请求头传递。 |
| 钉钉企业应用机器人 | `DINGTALK_CLIENT_ID`、`DINGTALK_CLIENT_SECRET`、`DINGTALK_CONVERSATION_ID` | 填应用凭证和目标群的 OpenConversation ID。可用 `DINGTALK_ROBOT_CODE` 指定机器人编码，留空使用 Client ID。 |
| 钉钉已有的群自定义机器人 | `DINGTALK_WEBHOOK_URL`、`DINGTALK_SIGNING_SECRET` | 填完整 HTTPS Webhook。启用「加签」时另填签名密钥。 |
| Telegram | `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID` | 填 BotFather 提供的 Bot Token，以及目标私聊、群组或频道的 Chat ID。 |
| Telegram 自建 Bot API 中转 | `TELEGRAM_API_BASE_URL` | 默认 `https://api.telegram.org`。需要中转时，填自有或可信服务的 HTTPS 基础地址。 |

## 钉钉

1. 在钉钉开发者后台创建同组织的企业内部应用，启用机器人并发布应用。为应用开通「机器人发送群聊消息」所需权限，在目标企业内部群添加机器人。[聊天机器人概述](https://open-dingtalk.github.io/developerpedia/docs/learn/bot/overview/) · [群内安装](https://open-dingtalk.github.io/developerpedia/docs/explore/tutorials/stream/bot/java/test-bot/) · [群消息 API](https://open.dingtalk.com/document/group/the-robot-sends-a-group-message)
2. 在「凭证与基础信息」复制 Client ID 和 Client Secret。获取目标群的 `openConversationId`，可通过开放平台的「机器人消息」能力查找，也可从机器人收到的群消息回调 `conversationId` 读取。[钉钉开放平台能力中心](https://open.dingtalk.com/) · [群消息回调格式](https://open-dingtalk.github.io/developerpedia/docs/learn/stream/protocol/)
3. 填入后台的「钉钉」。已有可用群自定义机器人也可以填完整的 HTTPS Webhook 和可选的密钥。企业应用资料齐全时使用企业应用。钉钉限制创建新的群自定义机器人，首次接入可走企业应用。[钉钉群自定义机器人的现状](https://open-dingtalk.github.io/developerpedia/docs/learn/bot/webhook/overview/)

如为已有自定义机器人设置了关键词校验，可使用日报和测试推送标题均包含的 `昆明`。[自定义机器人配置](https://open.dingtalk.com/document/robots/customize-robot-security-settings)

## Telegram

1. 向 Telegram 官方 `@BotFather` 发送 `/newbot` 并保留 Bot Token。私聊先打开机器人对话并发送 `/start`，群组先添加机器人并发送 `/start@机器人用户名`。[Telegram 创建机器人教程](https://core.telegram.org/bots/tutorial)
2. 通过官方 `getUpdates` 查看目标对话的 `message.chat.id`。频道需要赋予机器人发布权限，可以填公开频道的 `@username`，或填数值 Chat ID。已配置事件 Webhook 的机器人可以从现有接收端查看 Chat ID。[Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
3. 服务器直连 Telegram 不通时，可配置自有或可信的 HTTPS Bot API 中转，例如 `https://bot-api.example.com`。基础地址只填域名和可选的路径前缀，程序会追加 `/bot<TOKEN>/sendMessage`。中转服务会收到 Bot Token，请确认其可信。[Telegram Bot API 请求格式](https://core.telegram.org/bots/api#making-requests)

## 飞书、Bark 和通用 Webhook

飞书启用关键词校验时，请挑选推送标题中固定出现的词，也可以使用签名校验。获取 Webhook 和签名密钥的步骤见官方说明。[飞书自定义机器人使用指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN)

Bark 通过 `/push` 接收 JSON 请求。飞书、Bark、钉钉和 Telegram 对超长日报发送带提示的摘要，完整内容可在后台查看。[Bark 推送教程](https://github.com/Finb/Bark/blob/master/docs/tutorial.md)

通用 Webhook 收到 UTF-8 编码的 JSON，响应 `2xx` 即表示接收成功。`event_id` 和请求头 `Idempotency-Key` 在同一事件重试期间保持一致，接收服务可以用它们去重。

```json
{
  "title": "昆明 → 北京票价日报",
  "body": "完整的多日期查询结果",
  "event_id": "当次推送事件标识"
}
```

网络超时有时发生在接收服务已处理请求之后。因此在超时后重试或切换渠道时，可能收到重复通知。飞书的签名、关键词、IP 校验错误或 Webhook 的认证错误需要更新配置。
