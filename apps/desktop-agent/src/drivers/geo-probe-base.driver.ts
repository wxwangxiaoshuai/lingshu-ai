import type { DesktopActionDriver } from './types.js';

export interface GeoProbeDriverArgs {
  readonly keyword: string;
  readonly probeResultId?: string;
}

export interface GeoProbeDriverOutput {
  readonly engine: 'DOUBAO' | 'DEEPSEEK' | 'YUANBAO';
  readonly keyword: string;
  readonly probeResultId?: string;
  readonly answerSummary: string;
  readonly citedDomains: readonly string[];
  readonly citedUrls: ReadonlyArray<{ readonly title?: string; readonly url: string; readonly domain: string }>;
}

/** 构造真实 AI 引擎搜店探针驱动（豆包 / DeepSeek / 腾讯元宝，遇登录墙或验证码立即唤人接管） */
export function createGeoAiProbeDriver(spec: {
  readonly actionCode: 'geo.probe.doubao' | 'geo.probe.deepseek' | 'geo.probe.yuanbao';
  readonly engine: 'DOUBAO' | 'DEEPSEEK' | 'YUANBAO';
  readonly displayName: string;
  readonly entryUrl: string;
  readonly inputSelector: string;
  readonly submitSelector: string;
}): DesktopActionDriver<GeoProbeDriverArgs, GeoProbeDriverOutput> {
  return {
    actionCode: spec.actionCode,
    scope: 'BROWSER_SLOT',

    async execute(ctx, args) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      const page = ctx.page;
      if (!page) throw new Error(`${spec.engine}_PROBE_MISSING_PAGE`);

      await ctx.reportProgress('RUNNING', `正在打开 ${spec.displayName} 发起真实搜店探测`);
      await page.goto(spec.entryUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });

      const currentUrl = page.url();
      if (/login|signin|passport/i.test(currentUrl)) {
        const decision = await ctx.requestHumanTakeover(
          'LOGIN_EXPIRED',
          `请在浏览器中完成 ${spec.displayName} 登录，完成后点击「继续执行」`,
        );
        if (decision !== 'RESUMED') throw new Error(`GEO_PROBE_TAKEOVER_${decision}`);
      }

      if (typeof page.fill === 'function') {
        await page.fill(spec.inputSelector, args.keyword);
      }
      if (typeof page.click === 'function') {
        await page.click(spec.submitSelector);
      }

      await ctx.reportProgress('RUNNING', `正在采集 ${spec.displayName} 回答文本与引用信源`);
      // 只采集最新回答，排除导航、历史提问和仍在流式生成的内容。
      const read=()=>page.evaluate(()=>{
        const nodes=document.querySelectorAll<HTMLElement>('[data-message-author-role="assistant"],[data-role="assistant"],.ds-markdown,.hyc-content-md,[class*="markdown-body"],[class*="flow-markdown"]');
        const node=nodes[nodes.length-1];
        const links=Array.from(node?.querySelectorAll<HTMLAnchorElement>('a[href]')??[])
        .filter(a=>/^https?:$/.test(a.protocol)&&a.hostname!==location.hostname).slice(0,20)
        .map(a=>({title:a.innerText.slice(0,150),url:a.href,domain:a.hostname}));
        return {text:node?.innerText.trim().slice(0,4000)??'',links};
      });
      let extracted=await read();
      let stable=0;
      for(let i=0;i<60&&stable<2;i++){
        if(ctx.signal.aborted)throw Error('DESKTOP_EXECUTION_ABORTED');
        await new Promise(resolve=>setTimeout(resolve,750));
        const next=await read();
        stable=next.text&&next.text===extracted.text?stable+1:0;
        extracted=next;
      }
      if(stable<2)throw Error('GEO_ANSWER_NOT_CONFIRMED');
      const evidence = await ctx.captureAndUploadEvidence(`geo_probe_${spec.engine.toLowerCase()}`);

      const citedDomains = Array.from(new Set(extracted.links.map((l) => l.domain).filter(Boolean)));
      return {
        summary: `${spec.displayName} 探测完成：${args.keyword}`,
        data: {
          engine: spec.engine,
          keyword: args.keyword,
          probeResultId: args.probeResultId,
          answerSummary: extracted.text || `${spec.displayName} 已返回回答（详见存证截图）`,
          citedDomains,
          citedUrls: extracted.links,
        },
        evidenceFileIds: [evidence.fileId],
      };
    },
  };
}
