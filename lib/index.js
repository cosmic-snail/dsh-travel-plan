import Schema from "@deepseek-ai/schemastery";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region src/config.ts
/** Schemastery schema: defaults live here, not as plugin constants. */
const Config = Schema.object({
	searchMaxResults: Schema.number().default(8),
	searchTimeoutMs: Schema.number().default(3e4),
	verifyTimeoutMs: Schema.number().default(45e3),
	fetchMaxChars: Schema.number().default(8e3)
});
/**
* Reject non-positive integer config fields at load time.
* @param config - schema-defaulted plugin config.
* @returns the same object after the integer checks.
*/
function resolveConfig(config) {
	assertPositiveInteger("searchMaxResults", config.searchMaxResults);
	assertPositiveInteger("searchTimeoutMs", config.searchTimeoutMs);
	assertPositiveInteger("verifyTimeoutMs", config.verifyTimeoutMs);
	assertPositiveInteger("fetchMaxChars", config.fetchMaxChars);
	return config;
}
function assertPositiveInteger(name, value) {
	if (!Number.isInteger(value) || value < 1) throw new Error(`travel-plan: ${name} must be a positive integer`);
}
//#endregion
//#region src/skill.ts
const SKILL_FILE = new URL("../skill/SKILL.md", import.meta.url);
/** Directory the skill body may resolve relative resources against. */
const travelSkillResourceBase = {
	kind: "directory",
	path: fileURLToPath(new URL("../skill/", import.meta.url))
};
const DESCRIPTION = "Use when planning destination/date-based travel guides that need current social-platform, map, OTA, ticketing, and local web discovery for dense POI tables, TopK choices, travel themes, restaurants, cafes, shops, attractions, shows, activities, exhibitions, scene/photo spots, and day-by-day routes.";
/**
* Strip YAML frontmatter so the model sees only the instruction body.
* @param raw - full SKILL.md text.
* @returns markdown after the closing `---` fence, or the original text.
*/
function stripFrontmatter(raw) {
	if (!raw.startsWith("---")) return raw.trim();
	const end = raw.indexOf("\n---", 3);
	if (end === -1) return raw.trim();
	return raw.slice(end + 4).replace(/^\s*\n/, "").trimEnd();
}
/** Runtime skill contribution registered on `ctx.skills`. */
const travelSkill = {
	name: "plan-travel-guide",
	description: DESCRIPTION,
	whenToUse: DESCRIPTION,
	source: "runtime",
	invocation: {
		modelInvocable: true,
		userInvocable: true
	},
	resourceBase: travelSkillResourceBase,
	content: stripFrontmatter(readFileSync(SKILL_FILE, "utf8"))
};
/** Value-schema fragment for a list of {@link CitedSource}. */
const citedSourcesSchema = {
	type: "array",
	required: true,
	items: {
		type: "object",
		additionalProperties: false,
		properties: {
			url: {
				type: "string",
				required: true
			},
			title: { type: "string" },
			snippet: { type: "string" },
			publishedAt: { type: "string" }
		}
	}
};
/**
* Project one seam source, omitting absent optional fields.
* @param source - a `ctx.web` search source.
* @returns `{ url }` plus each present optional field.
*/
function projectSource(source) {
	return {
		url: source.url,
		...source.title !== void 0 ? { title: source.title } : {},
		...source.snippet !== void 0 ? { snippet: source.snippet } : {},
		...source.publishedAt !== void 0 ? { publishedAt: source.publishedAt } : {}
	};
}
/**
* Project a search outcome's citeable sources.
* @param result - a `ctx.web` search result.
* @returns sources with absent optional fields omitted.
*/
function projectSources(result) {
	return result.sources.map(projectSource);
}
/** Display label for a source: its title, else its hostname. */
function sourceLabel(url, title) {
	if (title !== void 0 && title.length > 0) return title;
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}
/**
* Format citeable sources as a markdown list.
* @param sources - projected search hits.
* @returns a markdown bullet list, or a placeholder when empty.
*/
function formatSourceList(sources) {
	if (sources.length === 0) return "No results found.";
	return sources.map((source) => {
		const label = sourceLabel(source.url, source.title);
		const meta = [];
		if (source.snippet !== void 0 && source.snippet.length > 0) meta.push(source.snippet);
		if (source.publishedAt !== void 0 && source.publishedAt.length > 0) meta.push(`(${source.publishedAt})`);
		const suffix = meta.length > 0 ? ` — ${meta.join(" ")}` : "";
		return `- [${label}](${source.url})${suffix}`;
	}).join("\n");
}
/**
* Extract a capped text body from a fetch result.
* @param result - a `ctx.web` fetch outcome.
* @param maxChars - maximum characters to keep.
* @returns status, final URL, truncated flag, and body text.
*/
function extractFetchedText(result, maxChars) {
	const raw = result.body.content;
	const truncated = result.truncated || raw.length > maxChars;
	return {
		url: result.url,
		statusCode: result.statusCode,
		truncated,
		content: raw.length > maxChars ? raw.slice(0, maxChars) : raw
	};
}
/**
* Reject a blank string argument the schema DSL cannot express.
* @param value - candidate string.
* @param field - argument name for the error.
* @returns the trimmed string.
*/
function requireNonEmpty(value, field) {
	const trimmed = value.trim();
	if (trimmed.length === 0) throw new Error(`${field} must be a non-empty string`);
	return trimmed;
}
//#endregion
//#region src/tools/route.ts
const PACES = [
	"relaxed",
	"moderate",
	"packed"
];
const SLOTS = [
	"morning",
	"lunch",
	"afternoon",
	"dinner",
	"evening"
];
const POI_TYPES = [
	"景点",
	"餐厅",
	"小吃",
	"咖啡",
	"商店",
	"市集",
	"展览",
	"演出",
	"剧场",
	"沉浸体验",
	"宠物咖",
	"运动娱乐",
	"手作",
	"桌游密室",
	"夜生活",
	"街区",
	"周边游",
	"机位",
	"巡礼",
	"取景地",
	"活动",
	"其他"
];
const SLOT_PREFERENCE = {
	景点: ["morning", "afternoon"],
	餐厅: ["lunch", "dinner"],
	小吃: [
		"lunch",
		"afternoon",
		"evening"
	],
	咖啡: ["morning", "afternoon"],
	商店: ["afternoon", "morning"],
	市集: ["afternoon", "evening"],
	展览: ["morning", "afternoon"],
	演出: ["evening", "afternoon"],
	剧场: ["evening", "afternoon"],
	沉浸体验: [
		"afternoon",
		"evening",
		"morning"
	],
	宠物咖: ["afternoon", "morning"],
	运动娱乐: ["afternoon", "morning"],
	手作: ["afternoon", "morning"],
	桌游密室: ["afternoon", "evening"],
	夜生活: ["evening"],
	街区: ["morning", "afternoon"],
	周边游: ["morning", "afternoon"],
	机位: [
		"morning",
		"afternoon",
		"evening"
	],
	巡礼: ["morning", "afternoon"],
	取景地: [
		"morning",
		"afternoon",
		"evening"
	],
	活动: [
		"morning",
		"afternoon",
		"evening"
	],
	其他: ["afternoon", "morning"]
};
const STAY_BUDGET = {
	relaxed: 240,
	moderate: 360,
	packed: 480
};
const SLOT_LABEL = {
	morning: "上午",
	lunch: "午餐",
	afternoon: "下午",
	dinner: "晚餐",
	evening: "晚上"
};
/**
* Cluster POIs by area, pack them into days by stay-time budget, and assign day parts.
* @param pois - verified candidate POIs.
* @param days - trip length in days.
* @param pace - daily stay-time budget.
* @returns scheduled days plus leftovers for TopK.
*/
function planRoute(pois, days, pace) {
	const budget = STAY_BUDGET[pace];
	const clusters = clusterByArea(pois);
	const unused = [];
	const dayAreas = Array.from({ length: days }, () => ({
		area: "",
		stops: []
	}));
	for (const cluster of clusters) {
		const target = pickDay(dayAreas, cluster.stops, budget);
		if (target === void 0) {
			unused.push(...cluster.stops);
			continue;
		}
		if (target.area.length === 0) target.area = cluster.area;
		const room = budget - stayTotal(target.stops);
		const { taken, leftover } = takeUntil(cluster.stops, room);
		target.stops.push(...taken);
		unused.push(...leftover);
	}
	return {
		days: dayAreas.map((entry, index) => ({
			day: index + 1,
			area: entry.area.length > 0 ? entry.area : "未分区",
			slots: assignSlots(entry.stops)
		})),
		unused
	};
}
/**
* Register `travel_plan_route`.
* @param ctx - context whose `tools` service is ready.
* @param config - cooperative timeout for the (CPU-bound) planner.
*/
function registerRouteTool(ctx, config) {
	ctx.tools.register(defineTool({
		name: "travel_plan_route",
		description: "Cluster verified POIs by area and fill morning/lunch/afternoon/dinner/evening slots. Call this after verification. The result is a geographic skeleton; you still write `1）完整 POI 总表` and `2）按天行程` with TopK backups for meals, shopping, activities, and shows.",
		parameters: {
			days: {
				type: "integer",
				required: true,
				description: "Number of itinerary days (end date minus start date, plus one)."
			},
			pace: {
				type: "string",
				enum: PACES,
				description: "Daily density. Default moderate."
			},
			driving: {
				type: "boolean",
				description: "True when the group is self-driving. Default false."
			},
			pois: {
				type: "array",
				required: true,
				description: "Verified candidate POIs to cluster. Extra POIs become unused TopK backups.",
				items: {
					type: "object",
					additionalProperties: false,
					properties: {
						name: {
							type: "string",
							required: true,
							description: "Concrete venue or scene name."
						},
						type: {
							type: "string",
							required: true,
							enum: POI_TYPES
						},
						area: {
							type: "string",
							required: true,
							description: "Neighborhood, mall, or corridor."
						},
						stayMinutes: {
							type: "integer",
							required: true,
							description: "Suggested stay in minutes."
						},
						theme: {
							type: "string",
							description: "Leading Theme Profile label."
						}
					}
				}
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					driving: {
						type: "boolean",
						required: true
					},
					days: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								day: {
									type: "integer",
									required: true
								},
								area: {
									type: "string",
									required: true
								},
								slots: {
									type: "array",
									required: true,
									items: {
										type: "object",
										additionalProperties: false,
										properties: {
											slot: {
												type: "string",
												required: true,
												enum: SLOTS
											},
											stops: {
												type: "array",
												required: true,
												items: poiOutputSchema()
											}
										}
									}
								}
							}
						}
					},
					unused: {
						type: "array",
						required: true,
						items: poiOutputSchema()
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: renderRoute(value)
			}]
		},
		timeoutMs: config.searchTimeoutMs,
		isConcurrencySafe: () => true,
		async execute(args) {
			if (!Number.isInteger(args.days) || args.days < 1) throw new Error("days must be an integer greater than or equal to 1");
			const planned = planRoute(args.pois.map((poi) => {
				if (!Number.isInteger(poi.stayMinutes) || poi.stayMinutes < 1) throw new Error(`stayMinutes must be a positive integer (${poi.name})`);
				return {
					name: requireNonEmpty(poi.name, "pois.name"),
					type: poi.type,
					area: requireNonEmpty(poi.area, "pois.area"),
					stayMinutes: poi.stayMinutes,
					...poi.theme !== void 0 && poi.theme.trim().length > 0 ? { theme: poi.theme.trim() } : {}
				};
			}), args.days, args.pace ?? "moderate");
			return {
				driving: args.driving ?? false,
				days: planned.days,
				unused: planned.unused
			};
		},
		presentCall(args) {
			return {
				card: "generic",
				title: `Route ${args.days} day(s)`,
				rawInput: `${args.pois.length} POIs`
			};
		}
	}));
}
function poiOutputSchema() {
	return {
		type: "object",
		additionalProperties: false,
		properties: {
			name: {
				type: "string",
				required: true
			},
			type: {
				type: "string",
				required: true,
				enum: POI_TYPES
			},
			area: {
				type: "string",
				required: true
			},
			stayMinutes: {
				type: "integer",
				required: true
			},
			theme: { type: "string" }
		}
	};
}
function clusterByArea(pois) {
	const groups = /* @__PURE__ */ new Map();
	for (const poi of pois) {
		const area = poi.area.trim();
		const list = groups.get(area) ?? [];
		list.push({
			name: poi.name,
			type: poi.type,
			area,
			stayMinutes: poi.stayMinutes,
			...poi.theme !== void 0 ? { theme: poi.theme } : {}
		});
		groups.set(area, list);
	}
	return [...groups.entries()].map(([area, stops]) => ({
		area,
		stops
	})).sort((left, right) => stayTotal(right.stops) - stayTotal(left.stops) || right.stops.length - left.stops.length);
}
function pickDay(days, incoming, budget) {
	const area = incoming[0]?.area ?? "";
	const same = days.find((day) => day.area === area && stayTotal(day.stops) < budget);
	if (same !== void 0) return same;
	return days.find((day) => day.area.length === 0 || stayTotal(day.stops) < budget);
}
function takeUntil(stops, room) {
	const taken = [];
	const leftover = [];
	let used = 0;
	for (const stop of stops) if (used + stop.stayMinutes <= room || taken.length === 0 && room > 0) {
		taken.push(stop);
		used += stop.stayMinutes;
	} else leftover.push(stop);
	return {
		taken,
		leftover
	};
}
function assignSlots(stops) {
	const buckets = {
		morning: [],
		lunch: [],
		afternoon: [],
		dinner: [],
		evening: []
	};
	for (const stop of stops) {
		const preferred = SLOT_PREFERENCE[stop.type];
		buckets[preferred.find((candidate) => buckets[candidate].length < slotCap(candidate)) ?? preferred[0] ?? "afternoon"].push(stop);
	}
	return SLOTS.map((slot) => ({
		slot,
		stops: buckets[slot]
	}));
}
function slotCap(slot) {
	if (slot === "lunch" || slot === "dinner") return 1;
	if (slot === "evening") return 2;
	return 3;
}
function stayTotal(stops) {
	return stops.reduce((sum, stop) => sum + stop.stayMinutes, 0);
}
function renderRoute(value) {
	const transit = value.driving ? "自驾：预留停车，晚餐前避免酒类为主的安排。" : "不自驾：步行、地铁、出租/网约车优先，同区串联、减少折返。";
	const dayBlocks = value.days.map((day) => {
		const rows = day.slots.map((entry) => {
			const names = entry.stops.length === 0 ? "（空，从邻区或 TopK 补）" : entry.stops.map((stop) => `${stop.name}（${stop.type}，${stop.stayMinutes} 分钟）`).join(" → ");
			return `| ${SLOT_LABEL[entry.slot]} | ${names} |`;
		});
		return [
			`### Day ${day.day}：${day.area}`,
			"",
			"| 时段 | 安排 |",
			"|---|---|",
			...rows
		].join("\n");
	});
	const unused = value.unused.length === 0 ? "无多余 POI。" : value.unused.map((stop) => `- ${stop.name}（${stop.type}，${stop.area}）`).join("\n");
	return [
		transit,
		"",
		"This is a geographic skeleton. Write the user-facing answer as exactly two top-level sections: `1）完整 POI 总表` and `2）按天行程`, including TopK backups for meals, shopping, activities/experiences, shows/exhibitions, and scenes. Every scheduled POI must appear in the table.",
		"",
		...dayBlocks,
		"",
		"### Unused (TopK backups)",
		"",
		unused
	].join("\n");
}
//#endregion
//#region src/platforms.ts
/** Supported social / web discovery families. */
const SOCIAL_PLATFORMS = [
	"xiaohongshu",
	"douyin",
	"weibo",
	"bilibili",
	"web",
	"instagram",
	"youtube",
	"reddit"
];
/** Default first-pass set: Chinese social families plus open web. */
const DEFAULT_SOCIAL_PLATFORMS = [
	"xiaohongshu",
	"douyin",
	"weibo",
	"bilibili",
	"web"
];
/** Non-social catalog families used for vocabulary and category sweeps. */
const CATALOG_FAMILIES = [
	"maps",
	"ota",
	"reviews",
	"ticketing",
	"official"
];
const SOCIAL_SITE_HINTS = {
	xiaohongshu: "(site:xiaohongshu.com OR site:xhslink.com OR site:rednote.com OR 小红书)",
	douyin: "(site:douyin.com OR site:iesdouyin.com OR 抖音 OR TikTok)",
	weibo: "(site:weibo.com OR site:weibo.cn OR 微博)",
	bilibili: "(site:bilibili.com OR site:b23.tv OR B站 OR 哔哩哔哩)",
	web: "",
	instagram: "(site:instagram.com OR Instagram)",
	youtube: "(site:youtube.com OR site:youtu.be OR YouTube)",
	reddit: "(site:reddit.com OR Reddit)"
};
const CATALOG_SITE_HINTS = {
	maps: "(高德 OR 百度地图 OR 腾讯地图 OR Google Maps OR Apple Maps OR Amap OR 地图)",
	ota: "(携程 OR 去哪儿 OR Trip.com OR Ctrip OR Klook OR GetYourGuide OR 当地玩乐)",
	reviews: "(大众点评 OR Dianping OR Tripadvisor OR Yelp OR OpenRice OR 点评)",
	ticketing: "(猫眼 OR 大麦 OR 豆瓣同城 OR Eventbrite OR Ticketmaster OR 购票 OR 演出)",
	official: "(官网 OR official OR 导览 OR 楼层目录 OR 旅游局 OR directory OR floor plan)"
};
/**
* Build the public-web query for one social platform family.
* @param platform - discovery family.
* @param destination - city, neighborhood, or corridor.
* @param query - theme or POI probe.
* @param area - optional lodging or district qualifier.
* @returns a search string that prefers that platform's public pages.
*/
function buildSocialQuery(platform, destination, query, area) {
	return joinQuery(destination, query, area, SOCIAL_SITE_HINTS[platform]);
}
/**
* Build the public-web query for one catalog family.
* @param family - map / OTA / review / ticketing / official.
* @param destination - city, neighborhood, or corridor.
* @param query - vocabulary or category probe.
* @param area - optional container, mall, or district qualifier.
* @returns a search string that prefers that catalog family's public pages.
*/
function buildCatalogQuery(family, destination, query, area) {
	return joinQuery(destination, query, area, CATALOG_SITE_HINTS[family]);
}
/**
* Expand `all` into the default Chinese+web first pass; otherwise a one-item list.
* @param platform - model argument.
* @returns platforms to search.
*/
function expandPlatforms(platform) {
	return platform === "all" ? DEFAULT_SOCIAL_PLATFORMS : [platform];
}
/**
* Expand `all` into the five catalog families; otherwise a one-item list.
* @param family - model argument.
* @returns catalog families to search.
*/
function expandCatalogFamilies(family) {
	return family === "all" ? CATALOG_FAMILIES : [family];
}
/** Human label used in tool output and evidence notes. */
function platformLabel(platform) {
	switch (platform) {
		case "xiaohongshu": return "小红书";
		case "douyin": return "抖音";
		case "weibo": return "微博";
		case "bilibili": return "B站";
		case "web": return "公开网页";
		case "instagram": return "Instagram";
		case "youtube": return "YouTube";
		case "reddit": return "Reddit";
		default: return platform;
	}
}
/** Human label used in catalog-search output. */
function catalogFamilyLabel(family) {
	switch (family) {
		case "maps": return "地图";
		case "ota": return "OTA/当地玩乐";
		case "reviews": return "点评";
		case "ticketing": return "票务/演出";
		case "official": return "官网/导览";
		default: return family;
	}
}
function joinQuery(destination, query, area, hint) {
	const parts = [destination];
	if (area !== void 0 && area.length > 0) parts.push(area);
	parts.push(query);
	if (hint.length > 0) parts.push(hint);
	return parts.join(" ");
}
//#endregion
//#region src/tools/search-catalog.ts
const FAMILY_ENUM = [...CATALOG_FAMILIES, "all"];
/**
* Register `travel_search_catalog`.
* @param ctx - context whose `tools` and `web` services are ready.
* @param config - search cap and cooperative timeout.
*/
function registerCatalogSearchTool(ctx, config) {
	ctx.tools.register(defineTool({
		name: "travel_search_catalog",
		description: "Search maps, OTA/local-play, reviews, ticketing, and official directories for travel vocabulary and category POIs. Use this for Local Vocabulary Discovery and Map/OTA/Ticketing Category Sweep before or with social discovery. Results are search snippets, not full pages.",
		parameters: {
			destination: {
				type: "string",
				required: true,
				description: "City, neighborhood, scenic corridor, or lodging area."
			},
			query: {
				type: "string",
				required: true,
				description: "Vocabulary or category probe, e.g. neighborhoods official site, 周边玩乐, 商场 楼层目录."
			},
			family: {
				type: "string",
				enum: FAMILY_ENUM,
				description: "Catalog family. Default all (maps + OTA + reviews + ticketing + official)."
			},
			area: {
				type: "string",
				description: "Optional container: mall, street, park, venue district, or metro corridor."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { families: {
					type: "array",
					required: true,
					items: {
						type: "object",
						additionalProperties: false,
						properties: {
							family: {
								type: "string",
								required: true,
								enum: CATALOG_FAMILIES
							},
							label: {
								type: "string",
								required: true
							},
							query: {
								type: "string",
								required: true
							},
							evidenceKind: {
								type: "string",
								required: true,
								const: "搜索结果摘要"
							},
							content: { type: "string" },
							sources: citedSourcesSchema,
							truncated: {
								type: "boolean",
								required: true
							}
						}
					}
				} }
			},
			render: (_args, value) => [{
				type: "text",
				text: renderCatalogSearch(value)
			}]
		},
		timeoutMs: config.searchTimeoutMs,
		isConcurrencySafe: () => true,
		async execute(args, exec) {
			const destination = requireNonEmpty(args.destination, "destination");
			const query = requireNonEmpty(args.query, "query");
			const area = args.area === void 0 ? void 0 : requireNonEmpty(args.area, "area");
			const families = expandCatalogFamilies(args.family ?? "all");
			return { families: await Promise.all(families.map(async (family) => {
				const built = buildCatalogQuery(family, destination, query, area);
				const result = await ctx.web.search({
					query: built,
					maxResults: config.searchMaxResults
				}, exec.signal);
				return {
					family,
					label: catalogFamilyLabel(family),
					query: built,
					evidenceKind: "搜索结果摘要",
					...result.content !== void 0 && result.content.length > 0 ? { content: result.content } : {},
					sources: projectSources(result),
					truncated: result.truncated
				};
			})) };
		},
		presentCall(args) {
			const family = args.family ?? "all";
			return {
				card: "generic",
				title: `${args.destination} · ${args.query}`,
				kind: "search",
				rawInput: `${family}: ${args.destination} ${args.query}`
			};
		}
	}));
}
function renderCatalogSearch(value) {
	return `${value.families.map((entry) => {
		const lines = [
			`## ${entry.label} (\`${entry.family}\`)`,
			"",
			`Query: ${entry.query}`,
			`Evidence: ${entry.evidenceKind}`
		];
		if (entry.content !== void 0 && entry.content.length > 0) lines.push("", entry.content);
		lines.push("", formatSourceList(entry.sources));
		if (entry.truncated) lines.push("", `(Showing the first ${entry.sources.length} sources. Refine the query for more.)`);
		return lines.join("\n");
	}).join("\n\n")}\n\nCite the relevant URLs above as markdown links. Weak social buzz is not a reason to drop a named map/OTA/ticketing venue.`;
}
//#endregion
//#region src/tools/search-social.ts
const PLATFORM_ENUM = [...SOCIAL_PLATFORMS, "all"];
/**
* Register `travel_search_social`.
* @param ctx - context whose `tools` and `web` services are ready.
* @param config - search cap and cooperative timeout.
*/
function registerSocialSearchTool(ctx, config) {
	ctx.tools.register(defineTool({
		name: "travel_search_social",
		description: "Search current public results for a travel theme or POI probe on 小红书, 抖音, 微博, B站, Instagram, YouTube, Reddit, or the open web. Use this for platform-led theme discovery. Default all is 小红书+抖音+微博+B站+web. Results are search snippets, not full posts.",
		parameters: {
			destination: {
				type: "string",
				required: true,
				description: "City, neighborhood, scenic corridor, or lodging area."
			},
			query: {
				type: "string",
				required: true,
				description: "Theme or POI probe, e.g. 二次元怎么玩, 谷子店, 夜景机位."
			},
			platform: {
				type: "string",
				enum: PLATFORM_ENUM,
				description: "Discovery family. Default all (小红书 + 抖音 + 微博 + B站 + web). Use instagram/youtube/reddit for non-CN destinations."
			},
			area: {
				type: "string",
				description: "Optional smaller area: hotel block, metro corridor, or district."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: { platforms: {
					type: "array",
					required: true,
					items: {
						type: "object",
						additionalProperties: false,
						properties: {
							platform: {
								type: "string",
								required: true,
								enum: SOCIAL_PLATFORMS
							},
							label: {
								type: "string",
								required: true
							},
							query: {
								type: "string",
								required: true
							},
							evidenceKind: {
								type: "string",
								required: true,
								const: "搜索结果摘要"
							},
							content: { type: "string" },
							sources: citedSourcesSchema,
							truncated: {
								type: "boolean",
								required: true
							}
						}
					}
				} }
			},
			render: (_args, value) => [{
				type: "text",
				text: renderSocialSearch(value)
			}]
		},
		timeoutMs: config.searchTimeoutMs,
		isConcurrencySafe: () => true,
		async execute(args, exec) {
			const destination = requireNonEmpty(args.destination, "destination");
			const query = requireNonEmpty(args.query, "query");
			const area = args.area === void 0 ? void 0 : requireNonEmpty(args.area, "area");
			const platforms = expandPlatforms(args.platform ?? "all");
			return { platforms: await Promise.all(platforms.map(async (platform) => {
				const built = buildSocialQuery(platform, destination, query, area);
				const result = await ctx.web.search({
					query: built,
					maxResults: config.searchMaxResults
				}, exec.signal);
				return {
					platform,
					label: platformLabel(platform),
					query: built,
					evidenceKind: "搜索结果摘要",
					...result.content !== void 0 && result.content.length > 0 ? { content: result.content } : {},
					sources: projectSources(result),
					truncated: result.truncated
				};
			})) };
		},
		presentCall(args) {
			const platform = args.platform ?? "all";
			return {
				card: "generic",
				title: `${args.destination} · ${args.query}`,
				kind: "search",
				rawInput: `${platform}: ${args.destination} ${args.query}`
			};
		}
	}));
}
function renderSocialSearch(value) {
	return `${value.platforms.map((entry) => {
		const lines = [
			`## ${entry.label} (\`${entry.platform}\`)`,
			"",
			`Query: ${entry.query}`,
			`Evidence: ${entry.evidenceKind}`
		];
		if (entry.content !== void 0 && entry.content.length > 0) lines.push("", entry.content);
		lines.push("", formatSourceList(entry.sources));
		if (entry.truncated) lines.push("", `(Showing the first ${entry.sources.length} sources. Refine the query for more.)`);
		return lines.join("\n");
	}).join("\n\n")}\n\nCite the relevant URLs above as markdown links. Do not pretend unread posts were opened.`;
}
//#endregion
//#region src/tools/verify-poi.ts
const FACTS = [
	"address",
	"hours",
	"status",
	"booking",
	"tickets",
	"event-dates",
	"sessions",
	"restrictions"
];
const FACT_QUERIES = {
	address: "地址 怎么去",
	hours: "营业时间 开门 关门 休息日",
	status: "停业 装修 闭店 暂停营业 迁址",
	booking: "预约 排队 等位",
	tickets: "门票 票务 预约入场 last entry",
	"event-dates": "展期 快闪 活动日期 开放时间",
	sessions: "场次 排期 演出时间 开放场次 session showtime",
	restrictions: "年龄限制 身高限制 孕妇 心脏病 宠物过敏 着装 last entry"
};
/**
* Register `travel_verify_poi`.
* @param ctx - context whose `tools` and `web` services are ready.
* @param config - search cap, timeout, and fetch character cap.
*/
function registerPoiVerifyTool(ctx, config) {
	ctx.tools.register(defineTool({
		name: "travel_verify_poi",
		description: "Verify time-sensitive POI facts from public web search (and an optional official URL). Use after catalog and social discovery, before putting a POI on the itinerary. Returns evidence snippets; interpret conflicts as uncertain rather than inventing hours or session times.",
		parameters: {
			name: {
				type: "string",
				required: true,
				description: "Concrete venue, shop, exhibition, show, activity, or scene name."
			},
			area: {
				type: "string",
				description: "District, mall, street, or metro exit that disambiguates branches."
			},
			dates: {
				type: "string",
				description: "Trip dates (ISO), required when checking event-dates / pop-ups."
			},
			facts: {
				type: "array",
				items: {
					type: "string",
					enum: FACTS
				},
				description: "Facts to check. Default: address, hours, and open/closed status. Add sessions and restrictions for shows, immersive, sports, pet cafes, and ticketed venues."
			},
			url: {
				type: "string",
				description: "Optional official, map, or business page to fetch in full."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					name: {
						type: "string",
						required: true
					},
					area: { type: "string" },
					dates: { type: "string" },
					checks: {
						type: "array",
						required: true,
						items: {
							type: "object",
							additionalProperties: false,
							properties: {
								fact: {
									type: "string",
									required: true,
									enum: FACTS
								},
								query: {
									type: "string",
									required: true
								},
								evidenceKind: {
									type: "string",
									required: true,
									const: "搜索结果摘要"
								},
								content: { type: "string" },
								sources: citedSourcesSchema,
								truncated: {
									type: "boolean",
									required: true
								}
							}
						}
					},
					fetched: {
						type: "object",
						additionalProperties: false,
						properties: {
							url: {
								type: "string",
								required: true
							},
							statusCode: {
								type: "integer",
								required: true
							},
							truncated: {
								type: "boolean",
								required: true
							},
							content: {
								type: "string",
								required: true
							}
						}
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: renderVerify(value)
			}]
		},
		timeoutMs: config.verifyTimeoutMs,
		isConcurrencySafe: () => true,
		async execute(args, exec) {
			const name = requireNonEmpty(args.name, "name");
			const area = args.area === void 0 ? void 0 : requireNonEmpty(args.area, "area");
			const dates = args.dates === void 0 ? void 0 : requireNonEmpty(args.dates, "dates");
			const facts = args.facts === void 0 || args.facts.length === 0 ? [
				"address",
				"hours",
				"status"
			] : args.facts;
			const place = area === void 0 ? name : `${name} ${area}`;
			const checks = await Promise.all(facts.map(async (fact) => {
				const extra = (fact === "event-dates" || fact === "sessions") && dates !== void 0 ? dates : "";
				const query = [
					place,
					FACT_QUERIES[fact],
					extra
				].filter((part) => part.length > 0).join(" ");
				const result = await ctx.web.search({
					query,
					maxResults: config.searchMaxResults
				}, exec.signal);
				return {
					fact,
					query,
					evidenceKind: "搜索结果摘要",
					...result.content !== void 0 && result.content.length > 0 ? { content: result.content } : {},
					sources: projectSources(result),
					truncated: result.truncated
				};
			}));
			let fetched;
			if (args.url !== void 0) {
				const url = requireNonEmpty(args.url, "url");
				fetched = extractFetchedText(await ctx.web.fetch({ url }, exec.signal), config.fetchMaxChars);
			}
			return {
				name,
				...area !== void 0 ? { area } : {},
				...dates !== void 0 ? { dates } : {},
				checks,
				...fetched !== void 0 ? { fetched } : {}
			};
		},
		presentCall(args) {
			return {
				card: "generic",
				title: `Verify ${args.name}`,
				kind: "search",
				rawInput: args.area === void 0 ? args.name : `${args.name} · ${args.area}`
			};
		}
	}));
}
function renderVerify(value) {
	const header = [
		`# ${value.name}`,
		value.area !== void 0 ? `Area: ${value.area}` : void 0,
		value.dates !== void 0 ? `Dates: ${value.dates}` : void 0,
		"",
		"Treat the following as public-web evidence. If sources conflict or only snippets exist, mark the fact uncertain in 注意事项. Do not invent hours, closures, session times, or event dates."
	].filter((line) => line !== void 0);
	const checks = value.checks.map((check) => {
		const lines = [
			`## ${check.fact}`,
			"",
			`Query: ${check.query}`,
			`Evidence: ${check.evidenceKind}`
		];
		if (check.content !== void 0 && check.content.length > 0) lines.push("", check.content);
		lines.push("", formatSourceList(check.sources));
		if (check.truncated) lines.push("", `(Showing the first ${check.sources.length} sources.)`);
		return lines.join("\n");
	});
	const fetched = value.fetched === void 0 ? [] : [
		"## Fetched page",
		"",
		`URL: ${value.fetched.url}`,
		`Status: ${value.fetched.statusCode}`,
		value.fetched.truncated ? "Body truncated." : void 0,
		"",
		value.fetched.content
	].filter((line) => line !== void 0);
	return [
		...header,
		"",
		...checks,
		...fetched.length > 0 ? ["", ...fetched] : []
	].join("\n");
}
//#endregion
//#region src/index.ts
/** Cordis plugin name used by loader diagnostics. */
const name = "travel-plan";
/** Skill registry and tool registry are required; web is optional so the skill still loads without a search provider. */
const inject = ["skills", "tools"];
/**
* Register the `plan-travel-guide` skill and travel tools.
* @param ctx - plugin context.
* @param config - schema-defaulted search and fetch limits.
*/
function apply(ctx, config = Config({})) {
	const resolved = resolveConfig(Config(config));
	ctx.skills.register(travelSkill);
	registerRouteTool(ctx, resolved);
	ctx.inject(["web"], (webCtx) => {
		registerCatalogSearchTool(webCtx, resolved);
		registerSocialSearchTool(webCtx, resolved);
		registerPoiVerifyTool(webCtx, resolved);
	});
}
//#endregion
export { Config, apply, inject, name };
