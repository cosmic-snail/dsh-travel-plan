/** Supported social / web discovery families. */
export const SOCIAL_PLATFORMS = ['xiaohongshu', 'douyin', 'weibo', 'bilibili', 'web'] as const

/** One discovery family, or all of them in one call. */
export type SocialPlatform = (typeof SOCIAL_PLATFORMS)[number]

/** Model-facing platform argument, including the fan-out value. */
export type SocialPlatformArg = SocialPlatform | 'all'

const SITE_HINTS: Record<SocialPlatform, string> = {
  xiaohongshu: '(site:xiaohongshu.com OR site:xhslink.com OR site:rednote.com OR 小红书)',
  douyin: '(site:douyin.com OR site:iesdouyin.com OR 抖音)',
  weibo: '(site:weibo.com OR site:weibo.cn OR 微博)',
  bilibili: '(site:bilibili.com OR site:b23.tv OR B站 OR 哔哩哔哩)',
  web: '',
}

/**
 * Build the public-web query for one platform family.
 * @param platform - discovery family.
 * @param destination - city, neighborhood, or corridor.
 * @param query - theme or POI probe.
 * @param area - optional lodging or district qualifier.
 * @returns a search string that prefers that platform's public pages.
 */
export function buildSocialQuery(
  platform: SocialPlatform,
  destination: string,
  query: string,
  area?: string,
): string {
  const parts = [destination]
  if (area !== undefined && area.length > 0) parts.push(area)
  parts.push(query)
  const hint = SITE_HINTS[platform]
  if (hint.length > 0) parts.push(hint)
  return parts.join(' ')
}

/**
 * Expand `all` into the five discovery families; otherwise a one-item list.
 * @param platform - model argument.
 * @returns platforms to search.
 */
export function expandPlatforms(platform: SocialPlatformArg): readonly SocialPlatform[] {
  return platform === 'all' ? SOCIAL_PLATFORMS : [platform]
}

/** Human label used in tool output and evidence notes. */
export function platformLabel(platform: SocialPlatform): string {
  switch (platform) {
    case 'xiaohongshu':
      return '小红书'
    case 'douyin':
      return '抖音'
    case 'weibo':
      return '微博'
    case 'bilibili':
      return 'B站'
    case 'web':
      return '公开网页'
    default: {
      const exhaustive: never = platform
      return exhaustive
    }
  }
}
