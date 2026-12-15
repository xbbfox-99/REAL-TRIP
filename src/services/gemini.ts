export interface ScannedReceipt {
  date: string;
  store: string;
  amount: number;
  preTaxAmount?: number;
  items: { name: string; translatedName: string; price: number }[];
}

let cachedGuidesMap: Record<string, string> | null = null;

async function loadPreGeneratedGuides(): Promise<Record<string, string>> {
  if (cachedGuidesMap) return cachedGuidesMap;
  const mod = await import('../data/preGeneratedGuides.json');
  cachedGuidesMap = (mod.default || mod) as Record<string, string>;
  return cachedGuidesMap;
}

const GENERIC_STOP_TITLES = new Set([
  '早餐', '午餐', '晚餐', '宵夜', '逛街', '出發', '離開', '退房', '起床', '休息', '回程', '咖啡', '餐廳'
]);

export function buildFallbackGuide(title: string, query?: string): string {
  const cleanTitle = title
    .replace(/\(.*?\)/g, '')
    .replace(/（.*?）/g, '')
    .replace(/\[.*?\]/g, '')
    .replace(/【.*?】/g, '')
    .replace(/^(早餐:|午餐:|晚餐:|出發|前往|住宿:|1\.|2\.|3\.|4\.|5\.|6\.)\s*/, '')
    .trim();

  const isJeju = title.includes('濟州') || (query && query.includes('濟州')) || title.includes('西歸浦') || title.includes('城山') || title.includes('牛島') || title.includes('涯月');

  return `📍 **${cleanTitle || title} - 旅遊導覽**

🌟 **特色與景點亮點**
${cleanTitle || title} 是${isJeju ? '韓國濟州島' : '旅遊行程'}中極具特色的熱門推薦點！不論是在在地特色體驗、景點打卡還是特調美食品嚐，都非常值得專程前往。

✨ **必看必吃重點**
- **特色體驗**：感受充滿在地風情的獨特氣氛，記錄旅遊美好的每一刻。
- **經典美味 / 特色伴手**：品嚐在地招牌風味餐點或人氣限定小吃，解鎖地道美味。
- **美照取景**：建議選在光線明亮或夕陽時段前來，能拍出高質感旅遊照！

💡 **旅遊小祕訣**
- **營業與候位**：熱門時段人潮較多，建議提早抵達或使用 KakaoMap / Naver Map / CatchTable 查看即時營業與候位資訊。
- **行程穿著**：若包含戶外步道或海岸地形，建議穿著舒適平底鞋並帶齊相機與隨身必備品。
- **導航導引**：建議事先儲存當地地點名稱或電話號碼，輸入導航更為精準流暢！`;
}

export async function getPreGeneratedGuide(title: string, query: string): Promise<string | null> {
  const guideMap = await loadPreGeneratedGuides();
  const exactKey = `${title}_${query}`;
  if (guideMap[exactKey]) return guideMap[exactKey];

  if (guideMap[title]) return guideMap[title];

  // Clean title: remove parenthesized content and prefixes like "早餐: ", "晚餐: ", "1. "
  const cleanTitle = title
    .replace(/\(.*?\)/g, '')
    .replace(/（.*?）/g, '')
    .replace(/^(早餐:|午餐:|晚餐:|出發|前往|住宿:|\d+\.)\s*/, '')
    .trim();

  if (guideMap[cleanTitle]) return guideMap[cleanTitle];

  // Avoid overly broad substring matches for short or generic titles
  if (cleanTitle.length < 3 || GENERIC_STOP_TITLES.has(cleanTitle)) {
    return null;
  }

  // Fuzzy match against existing keys
  for (const [k, val] of Object.entries(guideMap)) {
    if (k === exactKey || k === title || k === cleanTitle) return val;
    const [kTitle] = k.split('_');
    if (kTitle) {
      const cleanKTitle = kTitle
        .replace(/\(.*?\)/g, '')
        .replace(/（.*?）/g, '')
        .replace(/^(早餐:|午餐:|晚餐:|出發|前往|住宿:|\d+\.)\s*/, '')
        .trim();

      if (
        cleanKTitle.length >= 3 &&
        !GENERIC_STOP_TITLES.has(cleanKTitle) &&
        (cleanKTitle.includes(cleanTitle) || cleanTitle.includes(cleanKTitle))
      ) {
        return val;
      }
    }
  }

  return null;
}

const LOCAL_GEMINI_KEY_STORAGE = 'user_gemini_api_key';
const DIRECT_GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];

export function getStoredGeminiApiKey(): string {
  try {
    return (localStorage.getItem(LOCAL_GEMINI_KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function setStoredGeminiApiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(LOCAL_GEMINI_KEY_STORAGE, trimmed);
    } else {
      localStorage.removeItem(LOCAL_GEMINI_KEY_STORAGE);
    }
  } catch (e) {
    console.error('Failed to persist Gemini API key:', e);
  }
}

function isStaticGitHubPagesHost(): boolean {
  return typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');
}

function buildGuidePrompt(title: string, query: string): string {
  return `你是一位專業的旅遊導覽專家，熟悉亞洲熱門旅遊勝地（特別是日本大阪/京都以及韓國濟州島）的所有景點、特色美食與在地文化。
請詳細介紹「${title}」，參考關鍵字：${query || ''}。

回覆要求：
1. 使用繁體中文。
2. 格式簡潔，適合手機閱讀。
3. 包含：景點故事/背景歷史、必看/必吃推薦重點、實用入園/排隊/交通與用餐小技巧。
4. 每段落開頭使用相關 emoji。
5. 語氣親切活潑實用。`;
}

function parseNumericValue(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/,/g, '').replace(/[^0-9.]/g, '');
    const num = parseFloat(cleaned);
    return isNaN(num) ? 0 : num;
  }
  return 0;
}

function normalizeScannedReceipt(data: any): ScannedReceipt {
  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return {
    date: data?.date || localToday,
    store: data?.store || '未知店家',
    amount: parseNumericValue(data?.amount),
    preTaxAmount: data?.preTaxAmount ? parseNumericValue(data.preTaxAmount) : undefined,
    items: (Array.isArray(data?.items) ? data.items : []).map((item: any) => ({
      name: item?.name || '項目',
      translatedName: item?.translatedName || '未翻譯',
      price: parseNumericValue(item?.price),
    })),
  };
}

async function streamGuideDirect(
  title: string,
  query: string,
  apiKey: string,
  onChunk: (chunk: string) => void,
  signal?: AbortSignal
): Promise<boolean> {
  const prompt = buildGuidePrompt(title, query);

  for (const model of DIRECT_GEMINI_MODELS) {
    if (signal?.aborted) return false;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
      }),
    });

    if (response.status === 404) continue;
    if (!response.ok || !response.body) return false;

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let emitted = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || signal?.aborted) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const dataStr = trimmed.slice(6).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataStr);
            const parts = parsed?.candidates?.[0]?.content?.parts;
            if (Array.isArray(parts)) {
              for (const part of parts) {
                if (part?.text) {
                  emitted = true;
                  onChunk(part.text);
                }
              }
            }
          } catch {
            // Ignore partial JSON lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    return emitted;
  }

  return false;
}

async function scanReceiptDirect(
  base64Image: string,
  mimeType: string,
  apiKey: string,
  signal: AbortSignal
): Promise<ScannedReceipt> {
  const prompt = `你是一個精通日文、韓文與中文的多國語言收據與發票專家。請從這張旅遊發票或收據圖檔（韓國/日本發票、美妝店、超商、餐廳）精確提取相關資訊：
1. store: 店家品牌與分店名稱（韓文/日文或中文，如：이니스프리 明洞店）。
2. date: 日期格式 YYYY-MM-DD。
3. amount: 最終實付金額（數值，扣除折扣後的最終結算總金額）。
4. preTaxAmount: 課稅/過稅小計金額（數值，若有）。
5. items: 提取品項名稱 (name)、繁體中文翻譯 (translatedName) 與價格 (price)。`;

  const requestBody = {
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: mimeType || 'image/jpeg',
              data: base64Image,
            },
          },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          store: { type: 'STRING', description: '店家名稱' },
          date: { type: 'STRING', description: '日期 YYYY-MM-DD' },
          amount: { type: 'NUMBER', description: '最終實付總金額' },
          preTaxAmount: { type: 'NUMBER', description: '未稅/過稅金額' },
          items: {
            type: 'ARRAY',
            description: '消費品項列表',
            items: {
              type: 'OBJECT',
              properties: {
                name: { type: 'STRING', description: '原始品項名稱' },
                translatedName: { type: 'STRING', description: '繁體中文翻譯' },
                price: { type: 'NUMBER', description: '品項金額' },
              },
              required: ['name', 'translatedName', 'price'],
            },
          },
        },
        required: ['store', 'date', 'amount', 'items'],
      },
    },
  };

  let lastErrorMessage = '辨識失敗';

  for (const model of DIRECT_GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify(requestBody),
    });

    if (response.status === 404) {
      lastErrorMessage = `模型 ${model} 不可用`;
      continue;
    }

    if (response.status === 429) {
      throw new Error('QUOTA_EXCEEDED');
    }

    if (response.status === 400 || response.status === 401 || response.status === 403) {
      const errBody = await response.json().catch(() => ({}));
      const msg = errBody?.error?.message || '';
      if (msg.toLowerCase().includes('api key') || response.status === 401 || response.status === 403) {
        throw new Error('INVALID_API_KEY');
      }
      throw new Error(msg || `Gemini API 錯誤（HTTP ${response.status}）`);
    }

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      lastErrorMessage = errBody?.error?.message || `HTTP ${response.status}`;
      continue;
    }

    const resultJson = await response.json();
    const rawText: string =
      resultJson?.candidates?.[0]?.content?.parts
        ?.map((p: any) => p?.text || '')
        .join('') || '{}';

    let data: any = {};
    try {
      const cleaned = rawText.replace(/```json\n?|\n?```/g, '').trim();
      data = JSON.parse(cleaned);
    } catch {
      const match = rawText.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          data = JSON.parse(match[0]);
        } catch {
          // keep empty object
        }
      }
    }

    return normalizeScannedReceipt(data);
  }

  throw new Error(lastErrorMessage);
}

export async function getDestinationGuideStream(
  title: string,
  query: string,
  onChunk: (chunk: string) => void,
  signal?: AbortSignal
): Promise<void> {
  // Check pre-generated guides first
  const cached = await getPreGeneratedGuide(title, query);
  if (signal?.aborted) return;
  if (cached) {
    onChunk(cached);
    return;
  }

  const localKey = getStoredGeminiApiKey();

  // On GitHub Pages (static host without Express server), call Gemini directly if user configured a local key
  if (isStaticGitHubPagesHost()) {
    if (localKey) {
      try {
        const ok = await streamGuideDirect(title, query, localKey, onChunk, signal);
        if (ok || signal?.aborted) return;
      } catch (err: any) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        console.warn('Direct Gemini guide stream failed, falling back:', err);
      }
    }
    onChunk(buildFallbackGuide(title, query));
    return;
  }

  let receivedAnyChunk = false;

  try {
    const response = await fetch('/api/gemini/guide-stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      signal,
      body: JSON.stringify({ title, query, ...(localKey ? { apiKey: localKey } : {}) }),
    });

    if (signal?.aborted) return;

    if (!response.ok || !response.body) {
      if (localKey) {
        const ok = await streamGuideDirect(title, query, localKey, onChunk, signal);
        if (ok || signal?.aborted) return;
      }
      console.warn(`Guide API returned status ${response.status}. Using fallback guide.`);
      onChunk(buildFallbackGuide(title, query));
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done || signal?.aborted) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data: ')) {
            const dataStr = trimmed.slice(6).trim();
            if (dataStr === '[DONE]') {
              return;
            }
            try {
              const parsed = JSON.parse(dataStr);
              if (parsed.text) {
                receivedAnyChunk = true;
                onChunk(parsed.text);
              } else if (parsed.error) {
                if (!receivedAnyChunk) {
                  onChunk(buildFallbackGuide(title, query));
                }
                return;
              }
            } catch {
              // Raw text chunk pass-through
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  } catch (error: any) {
    if (error?.name === 'AbortError' || signal?.aborted) return;
    console.error('Gemini Guide Stream Client Error:', error);
    if (!receivedAnyChunk) {
      if (localKey) {
        try {
          const ok = await streamGuideDirect(title, query, localKey, onChunk, signal);
          if (ok || signal?.aborted) return;
        } catch {
          // fall through to fallback guide
        }
      }
      onChunk(buildFallbackGuide(title, query));
    }
  }
}

export async function getDestinationGuide(title: string, query: string): Promise<string> {
  const cached = await getPreGeneratedGuide(title, query);
  if (cached) {
    return cached;
  }

  let accumulated = '';
  await getDestinationGuideStream(title, query, (chunk) => {
    accumulated += chunk;
  });
  return accumulated || buildFallbackGuide(title, query);
}

export async function scanReceipt(base64Image: string, mimeType: string): Promise<ScannedReceipt | null> {
  const localKey = getStoredGeminiApiKey();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 90000);

  try {
    // On static GitHub Pages, skip /api/gemini/* 404/405 round-trip and call Gemini directly with local key
    if (isStaticGitHubPagesHost()) {
      if (!localKey) {
        throw new Error('NO_API_KEY_NEEDS_KEY');
      }
      return await scanReceiptDirect(base64Image, mimeType, localKey, controller.signal);
    }

    let response: Response;
    try {
      response = await fetch('/api/gemini/scan-receipt', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({ base64Image, mimeType, ...(localKey ? { apiKey: localKey } : {}) }),
      });
    } catch (fetchErr: any) {
      if (fetchErr?.name === 'AbortError') {
        throw new Error('辨識請求處理時間較長，請檢查網路連線或重新嘗試');
      }
      if (localKey) {
        return await scanReceiptDirect(base64Image, mimeType, localKey, controller.signal);
      }
      throw new Error('NO_API_KEY_NEEDS_KEY');
    }

    if (response.ok) {
      const data = await response.json();
      return normalizeScannedReceipt(data);
    }

    // If static server (404/405) or server lacks an API key, seamlessly fall back to direct browser Gemini call
    const contentType = response.headers.get('content-type') || '';
    let errJson: any = {};
    if (contentType.includes('application/json')) {
      errJson = await response.json().catch(() => ({}));
    }

    if (
      response.status === 404 ||
      response.status === 405 ||
      errJson.error === 'NO_API_KEY_NEEDS_KEY' ||
      String(errJson.error || '').includes('API_KEY')
    ) {
      if (localKey) {
        return await scanReceiptDirect(base64Image, mimeType, localKey, controller.signal);
      }
      throw new Error('NO_API_KEY_NEEDS_KEY');
    }

    if (response.status === 429 || errJson.error === 'QUOTA_EXCEEDED') {
      throw new Error('QUOTA_EXCEEDED');
    }

    if (response.status === 504 || errJson.error === 'SERVER_GEMINI_TIMEOUT') {
      throw new Error('辨識連線逾時，請再試一次。');
    }

    throw new Error(errJson.error || `辨識失敗（HTTP ${response.status}）`);
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      throw new Error('辨識請求處理時間較長，請檢查網路連線或重新嘗試');
    }
    console.error('❌ Receipt Scan Error:', error);
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}
