import md5 from "js-md5";
import { MOLAN_SOURCE_SCRIPT } from "../sources/molanSource";
import { XINGHAI_SOURCE_SCRIPT } from "../sources/xinghaiSource";
import { QINGLIANG_SOURCE_SCRIPT } from "../sources/qingliangSource";
import { universalFetch } from "./httpClient";
import {
  BuiltinLxPresetId,
  getLxSourceConfig,
  getProxyUrl,
  resetLxSourceConfig,
  setLxSourceConfig,
} from "../settings";
import { isAndroid } from "../utils/platform";

type LxRequestHandler = (params: {
  source: string;
  action: string;
  info: {
    type: string;
    musicInfo: {
      songmid: string;
      id: string;
      name: string;
      singer: string;
      hash?: string;
      [key: string]: any;
    };
  };
}) => Promise<string | { url: string; [key: string]: any }>;

interface LxSourceMeta {
  name?: string;
  version?: string;
  description?: string;
}

interface LxRuntimeInstance {
  id: string;
  label: string;
  scriptCode: string;
  meta: LxSourceMeta;
  requestHandler: LxRequestHandler | null;
  sources: Record<string, { name?: string; qualitys?: string[]; actions?: string[] }>;
  readyPromise: Promise<void>;
  initError?: string;
}

export interface CommunityLxPreset {
  id: string;
  name: string;
  desc: string;
  url: string;
  mirrorUrl?: string;
}

export const BUILTIN_PRESET_LABELS: Record<BuiltinLxPresetId, { name: string; desc: string }> = {
  auto: {
    name: "内置智能聚合（推荐）",
    desc: "自动串联 星海 v3.2.23 + 轻量 v2.1.0 + 墨澜 v4.5.1，多平台互补容灾",
  },
  xinghai: {
    name: "星海音乐源 v3.2.23",
    desc: "支持网易云 / 酷我 / 酷狗 / 咪咕高清及无损直链（新主域名 yy.kxwa.top）",
  },
  qingliang: {
    name: "轻量音源 v2.1.0 (MIT)",
    desc: "多线路并发取链并验证音频头，支持 QQ / 网易 / 酷狗 / 酷我",
  },
  molan: {
    name: "墨澜聚合音源 v4.5.1",
    desc: "保留旧版内置聚合引擎作备用参考",
  },
};

export const COMMUNITY_LX_PRESETS: CommunityLxPreset[] = [
  {
    id: "fish",
    name: "fish_music v1.9.0（全平台可用）",
    desc: "社区高可用多平台源，覆盖网易/酷我/QQ/酷狗/咪咕高清音频",
    url: "https://raw.githubusercontent.com/pdone/lx-music-source/main/fish/latest.js",
    mirrorUrl: "https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/fish/latest.js",
  },
  {
    id: "xinghai-latest",
    name: "星海音乐源（在线最新版）",
    desc: "自动拉取 GitHub 每日同步最新星海源脚本",
    url: "https://raw.githubusercontent.com/pdone/lx-music-source/main/xinghai/latest.js",
    mirrorUrl: "https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/xinghai/latest.js",
  },
  {
    id: "helloworld",
    name: "HelloWorld（在线最新版）",
    desc: "覆盖网易/酷我/咪咕无损线路，零依赖轻量脚本",
    url: "https://raw.githubusercontent.com/pdone/lx-music-source/main/helloworld/latest.js",
    mirrorUrl: "https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/helloworld/latest.js",
  },
  {
    id: "qingliang-latest",
    name: "轻量音源（在线最新版）",
    desc: "多源并发校验与冷却保护，适合 QQ / 酷我等",
    url: "https://raw.githubusercontent.com/pdone/lx-music-source/main/qingliang/latest.js",
    mirrorUrl: "https://gh-proxy.org/raw.githubusercontent.com/pdone/lx-music-source/main/qingliang/latest.js",
  },
];

function parseScriptMetadata(scriptCode: string): LxSourceMeta {
  const headerMatch = scriptCode.match(/\/\*[\s\S]{0,2000}?\*\//);
  const block = headerMatch ? headerMatch[0] : scriptCode.slice(0, 1200);
  const extract = (tag: string) => {
    const m = block.match(new RegExp(`@${tag}\\s+([^\\r\\n*]+)`));
    return m ? m[1].trim() : undefined;
  };
  return {
    name: extract("name"),
    version: extract("version"),
    description: extract("description"),
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function hexToUint8(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function uint8ToHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function tryParseJsonBody(rawText: string): any {
  const trimmed = rawText.trim();
  if (
    trimmed.startsWith("{") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith('"')
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return rawText;
    }
  }
  return rawText;
}

function buildUrlEncodedBody(obj: Record<string, any>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) {
      params.append(k, String(v));
    }
  }
  return params.toString();
}

function createLxInstance(id: string, fallbackLabel: string, scriptCode: string): LxRuntimeInstance {
  const meta = parseScriptMetadata(scriptCode);
  const label = meta.name
    ? `${meta.name}${meta.version ? ` ${meta.version.startsWith("v") ? meta.version : `v${meta.version}`}` : ""}`
    : fallbackLabel;

  let resolveReady!: () => void;
  let readySettled = false;
  const readyPromise = new Promise<void>(resolve => {
    resolveReady = resolve;
  });
  const markReady = () => {
    if (!readySettled) {
      readySettled = true;
      resolveReady();
    }
  };

  const instance: LxRuntimeInstance = {
    id,
    label,
    scriptCode,
    meta,
    requestHandler: null,
    sources: {},
    readyPromise,
  };

  let sentInited = false;
  const checkReady = () => {
    if (instance.requestHandler && sentInited) {
      markReady();
    }
  };

  const mockLx = {
    EVENT_NAMES: {
      request: "request",
      inited: "inited",
      updateAlert: "updateAlert",
    },
    request: (url: string, options: any, callback: (err: any, resp?: any) => void) => {
      const method = (options?.method || "GET").toUpperCase();
      const headers: Record<string, string> = { ...(options?.headers || {}) };
      if (!headers["User-Agent"] && !headers["user-agent"]) {
        headers["User-Agent"] = "lx-music-request/2.0.0";
      }

      const rawTimeout = Number(options?.timeout);
      const timeoutMs =
        Number.isFinite(rawTimeout) && rawTimeout > 0
          ? Math.min(Math.max(rawTimeout, 3000), 12000)
          : 8000;
      const reqController = new AbortController();
      const proxyUrl = getProxyUrl();

      const fetchOptions: any = {
        method,
        headers,
        signal: reqController.signal,
        timeoutMs,
      };

      if (proxyUrl) {
        fetchOptions.proxy = { all: proxyUrl };
      }

      if (options?.form && typeof options.form === "object") {
        fetchOptions.body = buildUrlEncodedBody(options.form);
        if (!headers["Content-Type"] && !headers["content-type"]) {
          headers["Content-Type"] = "application/x-www-form-urlencoded";
        }
      } else if (options?.body !== undefined && options?.body !== null) {
        if (typeof options.body === "string" || options.body instanceof Uint8Array) {
          fetchOptions.body = options.body;
        } else if (typeof options.body === "object") {
          const ct = String(headers["Content-Type"] || headers["content-type"] || "").toLowerCase();
          fetchOptions.body = ct.includes("x-www-form-urlencoded")
            ? buildUrlEncodedBody(options.body)
            : JSON.stringify(options.body);
        }
      }

      const bodyTimer = setTimeout(() => reqController.abort(), timeoutMs);
      universalFetch(url, fetchOptions)
        .then(async resp => {
          const text = await resp.text();
          const headerObj: Record<string, string> = {};
          resp.headers.forEach((val, key) => {
            headerObj[key] = val;
          });

          // 洛雪规范：JSON 响应自动解析为对象传入 resp.body，同时附带原始文本 raw
          const body = tryParseJsonBody(text);
          callback(null, {
            statusCode: resp.status,
            headers: headerObj,
            body,
            raw: text,
          });
        })
        .catch(err => {
          callback(err);
        })
        .finally(() => {
          clearTimeout(bodyTimer);
        });

      return () => {
        clearTimeout(bodyTimer);
        reqController.abort();
      };
    },
    on: (event: string, handler: any) => {
      if (event === "request" && typeof handler === "function") {
        instance.requestHandler = handler;
        checkReady();
      }
    },
    send: (event: string, data: any) => {
      if (event === "inited") {
        sentInited = true;
        if (data?.sources && typeof data.sources === "object") {
          instance.sources = data.sources;
        }
        checkReady();
      }
    },
    utils: {
      buffer: {
        from: (data: any, enc?: string) => {
          const nodeBuf = (globalThis as any).Buffer;
          if (nodeBuf && typeof nodeBuf.from === "function") {
            return nodeBuf.from(data, enc);
          }
          if (typeof data === "string") {
            if (enc === "base64") return base64ToUint8(data);
            if (enc === "hex") return hexToUint8(data);
            return new TextEncoder().encode(data);
          }
          return data instanceof Uint8Array ? data : new Uint8Array(data || []);
        },
        bufToString: (buf: Uint8Array, format: string = "utf8") => {
          const nodeBuf = (globalThis as any).Buffer;
          if (nodeBuf && typeof nodeBuf.from === "function") {
            return nodeBuf.from(buf).toString(format);
          }
          const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
          const fmt = format.toLowerCase();
          if (fmt === "base64") return uint8ToBase64(bytes);
          if (fmt === "hex") return uint8ToHex(bytes);
          return new TextDecoder("utf-8").decode(bytes);
        },
      },
      crypto: {
        md5: (str: string) => (md5 as unknown as (value: string) => string)(String(str ?? "")),
        randomBytes: (size: number) => {
          const out = new Uint8Array(Math.max(0, size || 0));
          if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
            crypto.getRandomValues(out);
          } else {
            for (let i = 0; i < out.length; i++) out[i] = Math.floor(Math.random() * 256);
          }
          return out;
        },
      },
    },
    env: isAndroid() ? "mobile" : "desktop",
    version: "2.0.0",
    currentScriptInfo: {
      rawScript: scriptCode,
      name: meta.name || fallbackLabel,
      version: meta.version || "1.0.0",
      description: meta.description || "",
    },
  };

  try {
    // 使用原型继承隔离每个实例的 globalThis.lx / window.lx，避免多源并存时顶层异步回调互相覆盖
    const scopedGlobal = Object.create(globalThis);
    Object.defineProperty(scopedGlobal, "lx", {
      value: mockLx,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    const runner = new Function("globalThis", "window", "lx", scriptCode);
    runner(scopedGlobal, scopedGlobal, mockLx);

    // 对同步注册了 requestHandler 但未调 send('inited') 的脚本也立刻视作就绪
    setTimeout(() => {
      if (instance.requestHandler) {
        markReady();
      }
    }, 300);
  } catch (err: any) {
    instance.initError = err?.message || String(err);
    console.warn(`[LXEngine] [${label}] 初始化失败:`, err);
    markReady();
  }

  return instance;
}

class LxSourceEngine {
  private initialized = false;
  private instances: LxRuntimeInstance[] = [];
  public sourceName = BUILTIN_PRESET_LABELS.auto.name;
  public sourceStatus = "就绪";

  private ensureInit() {
    if (!this.initialized) {
      this.reloadFromConfig();
    }
  }

  /**
   * 根据当前保存的音源设置重新初始化沙箱实例列表
   */
  public reloadFromConfig() {
    this.instances = [];
    const config = getLxSourceConfig();

    if (config.mode === "custom" && config.customScript) {
      const customInst = createLxInstance(
        "custom",
        config.customName || "自定义洛雪音源",
        config.customScript,
      );
      this.instances.push(customInst);
      this.sourceName = customInst.label;
      this.sourceStatus = customInst.initError
        ? `加载失败: ${customInst.initError}`
        : "已加载自定义音源";
      this.initialized = true;
      return;
    }

    const preset = config.builtinPreset || "auto";
    const builtinOrder: Array<{ id: BuiltinLxPresetId; label: string; code: string }> = [
      { id: "xinghai", label: BUILTIN_PRESET_LABELS.xinghai.name, code: XINGHAI_SOURCE_SCRIPT },
      { id: "qingliang", label: BUILTIN_PRESET_LABELS.qingliang.name, code: QINGLIANG_SOURCE_SCRIPT },
      { id: "molan", label: BUILTIN_PRESET_LABELS.molan.name, code: MOLAN_SOURCE_SCRIPT },
    ];

    const selected =
      preset === "auto"
        ? builtinOrder
        : builtinOrder.filter(item => item.id === preset);

    for (const item of selected) {
      this.instances.push(createLxInstance(item.id, item.label, item.code));
    }

    if (preset === "auto") {
      this.sourceName = BUILTIN_PRESET_LABELS.auto.name;
      this.sourceStatus = "就绪（星海 v3.2.23 + 轻量 v2.1.0 + 墨澜）";
    } else {
      const active = this.instances[0];
      this.sourceName = active?.label || BUILTIN_PRESET_LABELS[preset].name;
      this.sourceStatus = active?.initError ? `加载失败: ${active.initError}` : "已就绪";
    }

    this.initialized = true;
    console.log(`[LXEngine] ${this.sourceName} 已挂载（引擎数: ${this.instances.length}）`);
  }

  /**
   * 切换内置预设音源并持久化
   */
  public switchBuiltinPreset(presetId: BuiltinLxPresetId) {
    const prev = getLxSourceConfig();
    setLxSourceConfig({
      ...prev,
      mode: "builtin",
      builtinPreset: presetId,
      updatedAt: Date.now(),
    });
    this.reloadFromConfig();
  }

  /**
   * 恢复出厂默认（内置智能聚合）
   */
  public resetToDefault() {
    resetLxSourceConfig();
    this.reloadFromConfig();
  }

  /**
   * 校验并保存用户自定义洛雪脚本文本
   */
  public async loadCustomScript(
    scriptCode: string,
    options: { name?: string; url?: string } = {},
  ): Promise<{ ok: boolean; label: string; error?: string }> {
    const clean = (scriptCode || "").trim();
    if (!clean) {
      return { ok: false, label: "", error: "脚本内容不能为空" };
    }

    const probeInst = createLxInstance("probe", options.name || "自定义洛雪音源", clean);
    if (probeInst.initError) {
      return { ok: false, label: probeInst.label, error: `脚本语法或执行异常: ${probeInst.initError}` };
    }

    await Promise.race([
      probeInst.readyPromise,
      new Promise<void>(resolve => setTimeout(resolve, 3500)),
    ]);

    if (!probeInst.requestHandler) {
      return { ok: false, label: probeInst.label, error: "脚本未注册有效的洛雪 request 回调" };
    }

    const finalLabel = options.name?.trim() || probeInst.label;
    setLxSourceConfig({
      mode: "custom",
      builtinPreset: getLxSourceConfig().builtinPreset,
      customName: finalLabel,
      customScript: clean,
      customUrl: options.url,
      updatedAt: Date.now(),
    });
    this.reloadFromConfig();

    return { ok: true, label: this.sourceName };
  }

  /**
   * 从远程 URL 拉取洛雪音源脚本（GitHub Raw 自动附带 gh-proxy.org 加速镜像兜底）
   */
  public async importScriptFromUrl(
    rawUrl: string,
    options: { name?: string; mirrorUrl?: string } = {},
  ): Promise<{ ok: boolean; label: string; error?: string }> {
    const target = (rawUrl || "").trim();
    if (!/^https?:\/\//i.test(target)) {
      return { ok: false, label: "", error: "请输入有效的 http:// 或 https:// 脚本地址" };
    }

    const urls = [target];
    if (options.mirrorUrl && options.mirrorUrl !== target) {
      urls.push(options.mirrorUrl);
    } else if (target.startsWith("https://raw.githubusercontent.com/")) {
      urls.push(`https://gh-proxy.org/${target}`);
    }

    let lastError = "下载失败";
    for (const url of urls) {
      try {
        const resp = await universalFetch(url, { timeoutMs: 10000 });
        if (!resp.ok) {
          lastError = `HTTP ${resp.status}`;
          continue;
        }
        const text = await resp.text();
        if (!text || text.trim().startsWith("<!DOCTYPE") || text.trim().startsWith("<html")) {
          lastError = "返回了 HTML 页面，并非有效的 JS 脚本";
          continue;
        }
        return await this.loadCustomScript(text, {
          name: options.name,
          url: target,
        });
      } catch (err: any) {
        lastError = err?.message || String(err);
      }
    }

    return { ok: false, label: "", error: `远程脚本拉取失败: ${lastError}` };
  }

  private mapQuality(quality: string): string[] {
    switch (quality) {
      case "hires":
        return ["flac24bit", "hires", "flac", "320k", "128k"];
      case "lossless":
        return ["flac", "320k", "128k"];
      case "high":
        return ["320k", "128k"];
      case "standard":
      default:
        return ["128k", "320k"];
    }
  }

  private mapPlatform(platform: string): string {
    switch (platform) {
      case "kuwo":
        return "kw";
      case "netease":
        return "wy";
      case "tencent":
        return "tx";
      case "kugou":
        return "kg";
      case "migu":
        return "mg";
      default:
        return platform;
    }
  }

  private async querySingleInstance(
    inst: LxRuntimeInstance,
    lxPlatform: string,
    songId: string,
    song: { name: string; artist: string },
    qualityTiers: string[],
  ): Promise<string | null> {
    if (!inst.requestHandler) {
      await Promise.race([
        inst.readyPromise,
        new Promise<void>(resolve => setTimeout(resolve, 3500)),
      ]);
    }
    if (!inst.requestHandler) return null;

    // 若脚本通过 inited 声明了支持平台与音质，仅尝试受支持的交集；未声明时按全档位尝试
    const declaredMeta = inst.sources?.[lxPlatform];
    if (Object.keys(inst.sources).length > 0 && !declaredMeta) {
      return null;
    }
    const declaredQualities = declaredMeta?.qualitys;
    const effectiveTiers =
      Array.isArray(declaredQualities) && declaredQualities.length > 0
        ? qualityTiers.filter(q => declaredQualities.includes(q))
        : qualityTiers;
    const finalTiers = effectiveTiers.length > 0 ? effectiveTiers : qualityTiers;

    for (const q of finalTiers) {
      let guardTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          guardTimer = setTimeout(() => reject(new Error("Timeout")), 8500);
        });

        const parsePromise = inst.requestHandler({
          source: lxPlatform,
          action: "musicUrl",
          info: {
            type: q,
            musicInfo: {
              songmid: songId,
              id: songId,
              name: song.name,
              singer: song.artist,
              hash: songId,
            },
          },
        });

        const res = await Promise.race([parsePromise, timeoutPromise]);
        const finalUrl =
          typeof res === "string"
            ? res
            : res && typeof res.url === "string"
              ? res.url
              : null;

        if (finalUrl && finalUrl.startsWith("http")) {
          console.log(`[LXEngine:${inst.label}] 成功为 [${song.name}] (${lxPlatform}) 解析直链 (${q})`);
          return finalUrl;
        }
      } catch (_err) {
        // 继续尝试下一个降级音质档位
      } finally {
        if (guardTimer !== null) clearTimeout(guardTimer);
      }
    }

    return null;
  }

  /**
   * 依次通过洛雪音源解析首个可用直链
   */
  public async getSongUrl(
    platform: string,
    song: { id: string; url_id?: string; name: string; artist: string; [key: string]: any },
    quality: string = "high",
  ): Promise<string | null> {
    this.ensureInit();
    const lxPlatform = this.mapPlatform(platform);
    const qualityTiers = this.mapQuality(quality);
    const songId = song.url_id || song.id;

    for (const inst of this.instances) {
      const url = await this.querySingleInstance(inst, lxPlatform, songId, song, qualityTiers);
      if (url) return url;
    }

    return null;
  }

  /**
   * 收集当前挂载的所有洛雪音源实例解析出的候选直链池（用于播放受阻/试听自动切源）
   */
  public async getSongUrlCandidates(
    platform: string,
    song: { id: string; url_id?: string; name: string; artist: string; [key: string]: any },
    quality: string = "high",
  ): Promise<string[]> {
    this.ensureInit();
    const lxPlatform = this.mapPlatform(platform);
    const qualityTiers = this.mapQuality(quality);
    const songId = song.url_id || song.id;
    const urls: string[] = [];

    for (const inst of this.instances) {
      const url = await this.querySingleInstance(inst, lxPlatform, songId, song, qualityTiers);
      if (url && !urls.includes(url)) {
        urls.push(url);
      }
    }

    return urls;
  }

  public getEngineInfo() {
    this.ensureInit();
    return {
      sourceName: this.sourceName,
      sourceStatus: this.sourceStatus,
      instances: this.instances.map(i => ({
        id: i.id,
        label: i.label,
        hasError: Boolean(i.initError),
        error: i.initError,
        sources: Object.keys(i.sources),
      })),
    };
  }
}

export const lxSourceEngine = new LxSourceEngine();
