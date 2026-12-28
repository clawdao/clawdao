/**
 * `src/web-search-backend.ts` —— **网页搜索后端**（单一机制）。
 *
 * ## 为什么抽出来
 *
 * 之前这套「三后端降级」的搜索逻辑**只**长在 pi 扩展里
 * （`src/server/extensions/web-search.ts`），前端那条 `web_search_execute`
 * 命令拿不到 ⇒ 只能返回空数组。
 *
 * ⇒ 抽成独立模块，**两处共用同一份实现**
 *   （coding-standards §10 单一机制 —— 不许两套实现并存）。
 *
 * ## 三个后端（按顺序降级）
 *
 * | # | 后端 | 特点 |
 * |---|---|---|
 * 1 | DuckDuckGo Lite | 快、无需 key，**国内被墙** |
 * 2 | 百度 | 国内可达，HTML 解析 |
 * 3 | wttr.in | 天气专用（全球可达），最后兜底 |
 *
 * ⚠️ 全部都是**公开第三方接口** ⇒ 与 Rust 侧同一出口（sidecar 不做 SSRF
 *   白名单，因为这些 URL 是**硬编码**的厂商端点，不是用户可控的 URL）。
 */

/** 搜索结果（与前端 `WebSearchResult` 同形）。 */
export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

/**
 * 中国城市名 → 英文（wttr.in 只认英文）。
 * ⭐ 照搬 `extensions/web-search.ts` 的原表（同一个词条映射）。
 */
const CITY_NAME_MAP: Record<string, string> = {
  上海: 'Shanghai',
  北京: 'Beijing',
  深圳: 'Shenzhen',
  广州: 'Guangzhou',
  杭州: 'Hangzhou',
  成都: 'Chengdu',
  南京: 'Nanjing',
  武汉: 'Wuhan',
  西安: "Xi'an",
  重庆: 'Chongqing',
  天津: 'Tianjin',
  苏州: 'Suzhou',
  长沙: 'Changsha',
  青岛: 'Qingdao',
  大连: 'Dalian',
  厦门: 'Xiamen',
  郑州: 'Zhengzhou',
  济南: 'Jinan',
  沈阳: 'Shenyang',
  昆明: 'Kunming',
  福州: 'Fuzhou',
  南宁: 'Nanning',
  贵阳: 'Guiyang',
  合肥: 'Hefei',
  南昌: 'Nanchang',
  太原: 'Taiyuan',
  长春: 'Changchun',
  哈尔滨: 'Harbin',
  石家庄: 'Shijiazhuang',
  兰州: 'Lanzhou',
  乌鲁木齐: 'Urumqi',
  呼和浩特: 'Hohhot',
  拉萨: 'Lhasa',
  银川: 'Yinchuan',
  西宁: 'Xining',
  海口: 'Haikou',
  台北: 'Taipei',
  香港: 'Hong+Kong',
  澳门: 'Macao',
  珠海: 'Zhuhai',
  东莞: 'Dongguan',
  佛山: 'Foshan',
  无锡: 'Wuxi',
  宁波: 'Ningbo',
  温州: 'Wenzhou',
  三亚: 'Sanya',
  桂林: 'Guilin',
  大理: 'Dali',
  丽江: 'Lijiang',
  烟台: 'Yantai',
  威海: 'Weihai',
};

/** 把 `maxResults` 夹到 [1, 20]，默认值 5。 */
export function clampMaxResults(value: unknown, def = 5): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return def;
  const n = Math.floor(value);
  if (n < 1) return 1;
  if (n > 20) return 20;
  return n;
}

/* ----------------------------------------------------------- 后端 1：DDG */

async function searchDuckDuckGo(query: string, max: number): Promise<WebSearchResult[]> {
  const encoded = encodeURIComponent(query);
  const resp = await fetch(`https://lite.duckduckgo.com/lite/?q=${encoded}`, {
    headers: { 'User-Agent': 'ClawDAO/1.0' },
    signal: AbortSignal.timeout(5000),
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const results: WebSearchResult[] = [];
  const rowRe =
    /<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>\s*<span[^>]*>([^<]*)<\/span>/g;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(html)) !== null && results.length < max) {
    let url = m[1];
    if (url.startsWith('//')) url = 'https:' + url;
    if (url.startsWith('/l/?uddg=')) {
      try {
        url = decodeURIComponent(url.slice('/l/?uddg='.length));
      } catch {
        /* 保留原样 */
      }
    }
    results.push({ title: m[2].trim(), url, snippet: m[3]?.trim() ?? '' });
  }
  return results;
}

/* ---------------------------------------------------------- 后端 2：百度 */

async function searchBaidu(query: string, max: number): Promise<WebSearchResult[]> {
  const encoded = encodeURIComponent(query);
  const resp = await fetch(`https://www.baidu.com/s?wd=${encoded}&rn=${max}`, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      Accept: 'text/html',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const results: WebSearchResult[] = [];
  const cardRe =
    /<h3[^>]*class="[^"]*t[^"]*"[^>]*>[\s\S]*?<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h3>/gi;
  const snippetRe = /<span[^>]*class="[^"]*content-right[^"]*"[^>]*>([\s\S]*?)<\/span>/gi;
  const snippets: string[] = [];
  let snipM: RegExpExecArray | null;
  while ((snipM = snippetRe.exec(html)) !== null) {
    snippets.push(snipM[1].replace(/<[^>]*>/g, '').trim());
  }
  let cardM: RegExpExecArray | null;
  let snipIdx = 0;
  while ((cardM = cardRe.exec(html)) !== null && results.length < max) {
    const url = cardM[1];
    const title = cardM[2].replace(/<[^>]*>/g, '').trim();
    const snippet = snipIdx < snippets.length ? snippets[snipIdx++] : '';
    if (title && !url.includes('baidu.com')) {
      results.push({ title, url, snippet: (snippet ?? '').slice(0, 200) });
    }
  }
  return results;
}

/* -------------------------------------------------------- 后端 3：wttr.in */

async function searchWttr(query: string): Promise<WebSearchResult[]> {
  const encoded = encodeURIComponent(query);
  let city = encoded;
  for (const [cn, en] of Object.entries(CITY_NAME_MAP)) {
    if (query.includes(cn)) {
      city = en;
      break;
    }
  }
  const url =
    `https://wttr.in/${city}?format=%l:+%C,+%t,+%E6%B9%BF%E5%BA%A6%h,+%E9%A3%8E%E9%80%9F%w&lang=zh`;
  // ⭐ 用 **fetch** 而不是 `Bun.spawn(['curl', …])`：
  //   ① fetch 可被测试打桩 ⇒ 后端降级链**可测**（原来 curl 打真网络，
  //      单测既慢又不稳定）；
  //   ② 不依赖外部 curl 二进制（Windows 上 curl 的参数语义还不同）。
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'ClawDAO/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return [];
  const raw = (await resp.text()).trim();
  if (!raw || raw.startsWith('Unknown')) return [];
  return [{ title: query, url: `https://wttr.in/${city}`, snippet: raw }];
}

/**
 * 执行一次网页搜索（三个后端依次降级）。
 *
 * ⭐ **全部后端都不可达时抛错**（而不是静默返回空数组）——
 *   前端契约里「空数组」表示「有后端但没结果」，两者语义不同。
 */
export async function searchWeb(
  query: string,
  maxResults?: unknown,
): Promise<WebSearchResult[]> {
  const q = query.trim();
  if (q.length === 0) {
    throw new Error('query 必须是非空字符串');
  }
  const max = clampMaxResults(maxResults);

  try {
    const r = await searchDuckDuckGo(q, max);
    if (r.length > 0) return r;
  } catch {
    /* DDG 不可达 ⇒ 换下一个 */
  }

  try {
    const r = await searchBaidu(q, max);
    if (r.length > 0) return r;
  } catch {
    /* 百度不可达 ⇒ 换下一个 */
  }

  try {
    const r = await searchWttr(q);
    if (r.length > 0) return r;
  } catch {
    /* wttr.in 不可达 */
  }

  throw new Error('无法连接到搜索后端，请检查网络连接');
}

/** 搜索结果是否**只**来自天气后端（可能答非所问）。 */
export function isWeatherOnly(results: WebSearchResult[]): boolean {
  return (
    results.length === 1 &&
    results[0].url.includes('wttr.in') &&
    !results[0].snippet.includes('°C')
  );
}
