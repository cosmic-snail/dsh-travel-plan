# dsh-travel-plan

给 DeepSeek Harness 加一套**能照着走的旅行攻略**：输入目的地和日期，先从小红书、抖音、微博、B站看这个主题在当地怎么玩，再核验营业时间和活动日期，最后排出按天路线。

不是城市介绍，也不是「附近有哪些商场」。最终固定两段：

1. **完整 POI 总表** — 具体店名、楼层、机位、餐厅，带来源和主题证据
2. **按天行程** — 上午 / 午餐 / 下午 / 晚餐 / 晚上，外加 TopK 备选

**POI（Point of Interest，兴趣点）** 是地图上一个有位置、能点名的地方：某家店、某个机位、某家餐厅，不是「南京路」「某商场」这种片区。一条 POI 通常带名称、类别、地址、营业时间。攻略做到这个粒度，行程才能照着走。流程就是三步：社交帖里把点挖出来（鲜活但不结构化）→ 核验开闭店和展期 → 按区域串成一天。

仓库：[github.com/cosmic-snail/dsh-travel-plan](https://github.com/cosmic-snail/dsh-travel-plan) · 标签 [`dsh-plugin`](https://github.com/topics/dsh-plugin)

## 一眼看懂：它解决什么

直接对模型说「帮我做攻略」，常见结果是百科式介绍、只写到街区/商场、营业时间过时、主题被套成固定模板（比如「二次元 = 谷子店」）。

这个插件把流程钉死：

| 常见问题 | 这个插件怎么处理 |
|---|---|
| 空泛的城市介绍 | 只输出 POI 表和按天行程，要求具体店、具体机位 |
| 套全国通用模板 | 先搜「这个主题在这里通常怎么玩」，按当地帖子建主题画像 |
| 小红书热帖当事实 | 社交结果标成「搜索结果摘要」；营业时间、闭店、展期走核验 |
| 一天折返半个城 | 按区域聚类，同区串联 |
| 只有一个午餐推荐 | 每个决策位给 TopK：本地 / 平价 / 咖啡 / 机位都有替换 |

适合：「上海南京路一天，五个人，二次元，不自驾」「香港旺角两天，复古文艺探店」。

不适合：只问某家店今天开不开；只要一段营销文案；完全离线、不能搜公开网页。

## 安装

需要 [Node.js](https://nodejs.org/) `^22.19 || >=24` 和 [dsh CLI](https://github.com/deepseek-ai/deepseek-harness)。Web UI / headless 默认带网页搜索。

```sh
dsh plugin --profile web add github:cosmic-snail/dsh-travel-plan
dsh web
```

无头：

```sh
dsh plugin --profile headless add github:cosmic-snail/dsh-travel-plan
dsh --profile headless "使用 /plan-travel-guide，帮我规划 2026-10-03 一天，地点围绕上海南京路。五个人，不自驾，中等预算，节奏适中，主题二次元。"
```

Git 安装已带预构建 `lib/`，**不用** `allowBuilds`。卸载：

```sh
dsh plugin --profile web remove dsh-travel-plan
```

## 怎么用

会话里点名 skill：

```
使用 /plan-travel-guide，帮我规划 2026-10-03 到 2026-10-05 的旅行攻略。
目的地：香港旺角
住宿：香港富荟旺角酒店
人数：5人
交通：不自驾
预算：中等
节奏：适中
主题：二次元、复古文艺探店
```

必填：目的地、开始日期、结束日期。人数、预算、主题、是否自驾等缺了会用合理默认值，不会为这些停下来追问。

## 它往 Harness 里加了什么

| 类型 | 名称 | 作用 |
|---|---|---|
| Skill | `plan-travel-guide` | 工作流和输出格式：主题发现 → 核验 → 排程 |
| 工具 | `travel_search_social` | 按平台搜小红书 / 抖音 / 微博 / B站 / 公开网页 |
| 工具 | `travel_verify_poi` | 核验地址、营业时间、开闭店、预约、票务、活动日期 |
| 工具 | `travel_plan_route` | 按区域聚类，填上午到晚上的时段 |

社交帖只当发现信号。打不开的帖子不会假装读过，也不会编造链接。

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖这一行（patch 替换整段 `config`，改了就要把用到的键写全）：

```yaml
- id: travel-planner
  config:
    searchMaxResults: 8
    searchTimeoutMs: 30000
    verifyTimeoutMs: 45000
    fetchMaxChars: 8000
```

| 字段 | 默认 | 含义 |
|---|---|---|
| `searchMaxResults` | `8` | 每个平台一次搜索返回的来源上限 |
| `searchTimeoutMs` | `30000` | `travel_search_social` 超时（毫秒） |
| `verifyTimeoutMs` | `45000` | `travel_verify_poi` 超时（毫秒） |
| `fetchMaxChars` | `8000` | 核验时抓取页面的字符上限 |

没有可用的网页搜索提供方时，skill 和 `travel_plan_route` 仍会加载，两个搜索类工具不会出现。

## 在 Harness 源码树里开发

把本目录放在 DeepSeek Harness checkout 旁，可直接加载 TypeScript：

```sh
pnpm dsh web --patch ./travel-plugin/cordis.yml
```

`cordis.yml` 里是 `src/index.ts` 的绝对路径。发布前重新构建：

```sh
pnpm install
pnpm build
```

## 来源

工作流和输出格式来自 [TravelPlan-Skill](https://github.com/cosmic-snail/TravelPlan-Skill)。打包方式见 [dsh 插件发布教程](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md)。
