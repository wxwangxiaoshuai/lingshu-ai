import {it,expect} from 'vitest';
import {DEFAULT_PRICING_METERS} from '@lingshu/billing';
import {nextUnderstandingAction,quoteUnderstanding,requiredSteps} from './understanding.js';
import {sliceWavChunks} from '../media-probe.js';

it('有声视频最多十二帧且按60秒分段转写，音频不派视觉，无声视频不派转写',()=>{
  const video={mediaType:'VIDEO',durationMs:180001,hasAudio:true} as const;
  const {steps,seconds,asrChunks}=requiredSteps(video);
  expect(seconds).toBe(181);
  expect(asrChunks).toBe(4);
  expect(steps.filter(s=>s==='VISION')).toHaveLength(12);
  expect(steps.filter(s=>s==='OCR')).toHaveLength(12);
  expect(steps.filter(s=>s==='ASR')).toHaveLength(4);
  expect(requiredSteps({...video,hasAudio:false}).steps).not.toContain('ASR');
  expect(requiredSteps({...video,mediaType:'AUDIO',durationMs:60000}).steps).toEqual(['ASR','SUMMARY','EMBEDDING']);
  expect(requiredSteps({...video,mediaType:'AUDIO'}).steps).toEqual(['ASR','ASR','ASR','ASR','SUMMARY','EMBEDDING']);
  const fakeWav=Buffer.concat([Buffer.alloc(44),Buffer.alloc(125*32000,1)]);
  const chunks=sliceWavChunks(fakeWav,125);
  expect(chunks.map(c=>c.seconds)).toEqual([60,60,5]);
  expect(chunks.every(c=>c.wav.subarray(0,4).toString()==='RIFF'&&c.wav.length<=25*1024*1024)).toBe(true);
});

it('子项逐次取整并锁版本，缺价或父项折扣拒绝预冻结',()=>{
  const rule={...DEFAULT_PRICING_METERS.find(m=>m.meterKey==='asset.understand')!,version:1};
  const item={rule:{...rule,meterKey:'test.media'},usage:{mode:'FLAT_UNIT' as const,quantity:1}};
  const media={mediaType:'AUDIO' as const,durationMs:1001,hasAudio:true};
  const bounds={ASR:item,SUMMARY:item,EMBEDDING:item};
  expect(quoteUnderstanding(media,'PRO',new Date(),rule,bounds).estimatedUsage.quantity).toBe(4);
  expect(()=>quoteUnderstanding(media,'PRO',new Date(),rule,{})).toThrow();
  expect(()=>quoteUnderstanding(media,'PRO',new Date(),{...rule,planDiscountBps:{PRO:9000}},bounds)).toThrow();
});

it('仅完整的扣款或零用量证据可发布，旧执行者停止，未知回执不释放',()=>{
  const evidence={current:true,ownsEpoch:true,pending:false,snapshotValid:true,intent:'SETTLING',
    points:0,ledger:'NONE',bill:'RELEASED',reason:'ZERO_USAGE'} as const;
  expect(nextUnderstandingAction(evidence)).toBe('PUBLISH');
  expect(nextUnderstandingAction({...evidence,reason:null})).toBe('RECONCILE');
  expect(nextUnderstandingAction({...evidence,ownsEpoch:false})).toBe('STOP');
  expect(nextUnderstandingAction({...evidence,bill:'HELD',pending:true})).toBe('RECONCILE');
  expect(nextUnderstandingAction({...evidence,bill:'COMMITTED',ledger:'MATCHED',points:8,snapshotValid:false})).toBe('REFUND_CASE');
  expect(nextUnderstandingAction({...evidence,intent:'RELEASING',reason:'ASR_FAILED',confirmedFailureReason:'ASR_FAILED'}))
    .toBe('FAIL_WITHOUT_DEBIT');
});
