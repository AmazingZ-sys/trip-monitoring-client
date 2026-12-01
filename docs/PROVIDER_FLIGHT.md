# 机票数据源

机票按一名成人、单程经济舱查询，覆盖昆明长水（KMG）至北京首都（PEK）和大兴（PKX）。系统按各已配置来源当日可核验的人民币含税总价排序。同价时优先显示费用明细更多的报价。可比价的范围取决于所配置数据源的库存和渠道覆盖。

| 环境变量 | 来源 | 返回价格 |
| --- | --- | --- |
| `APISH_KEY` | API.SH 的 Trip.com 接口 | 携程国际版单程含税总价和合计税费 |
| `SERPAPI_KEY` | SerpApi 的 Google Flights 接口 | 多航司单程含必要税费报价，机场建设费和燃油附加费明细通常缺失 |
| `DAOYOU_FLIGHT_KEY` | 道友 API 国航航班接口 | 国航经济舱票面价及可得的税费明细，每个到达机场单独查询 |
| `TICKET_MONITOR_URL` | `dengmeiluan/ticket-monitoring` 采集服务（Sidecar 或桌面端本机引擎） | 支持含税总价或国内 OTA 参考裸价（默认独立展示，可选开启估算含税） |

1. 从数据源控制台获取至少一项密钥。 [API.SH 控制台](https://app.api.sh) · [SerpApi API Key 页面](https://serpapi.com/manage-api-key) · [道友 API 国航接口](https://daoyouapi.com/doc/882)
2. 打开后台「数据源设置」，填入对应密钥并保存。每个数据源独立生效，未在后台设置的项可继续使用表中的环境变量。
3. 选择未来日期并点击「立即查询」，检查返回的机场、总价和来源。机票表格提供线路与日期的手动查询链接，实际成交价以下单页为准。

API.SH 是独立第三方服务，提供结构化的 Trip.com 报价。系统以人民币查询昆明至北京全机场的单程票，并要求实时获取。供应方只提供合计税费时，页面可显示由总价减税额得到的票面价，机建及燃油拆分保留为空。[API.SH 航班接口文档](https://api.sh/docs/tripcom-flights) · [API.SH 缓存与用量说明](https://api.sh/docs#caching) · [Trip.com 昆明到北京含税说明](https://www.trip.com/flights/airport-kmg-city-bjs/)

SerpApi 每次请求查询两个到达机场，使用人民币、单程与价格排序，包含返回列表中的中转报价。配置多个监控日期会相应增加请求量，定时重试和手动刷新也占用额度。[SerpApi 接口文档](https://serpapi.com/google-flights-api) · [SerpApi 用量说明](https://serpapi.com/pricing) · [Google Flights 昆明到北京报价及含税说明](https://www.google.com/travel/flights/flights-from-kunming-to-beijing.html)

道友 API 用于个人学习、研究场景，覆盖范围为该接口的国航航班。系统将机建费、燃油费和底价从供应方字段读取，并核对票面加税费等于含税总价。来源列出其他税费时，总价包含这些费用。来源没有提供某个分项时，界面将该分项记为缺失。该接口的两次机场请求按免费额度的间隔串行发出。[道友国航接口响应及使用说明](https://daoyouapi.com/doc/882)

飞猪开放平台的国内机票导购接口需要应用凭据，公开文档列出销售价和票面价字段。本项目的实时结果使用有明确定义的含税总价来源。携程和其他平台的会员优惠或优惠券可能使下单金额变化。[飞猪开放平台国内机票接口](https://open.alitrip.com/docs/api.htm?apiId=23247)

截至交付，三个机票接口均验证了未授权访问时的响应。成功报价、跨源回退及含税核验由模拟响应测试验证，配置真实平台密钥后可完成线上报价联调。
