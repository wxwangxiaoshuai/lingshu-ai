import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { it, expect } from 'vitest';
import { probeAsset } from './media-probe.js';

it('真机解码静帧、音频、短视频封面及超时长视频', async()=>{
  const generate = async (...args:string[]) => (await promisify(execFile)('ffmpeg',
    ['-v','error','-f','lavfi','-i',...args,'pipe:1'],{encoding:'buffer',timeout:90000})).stdout;
  const png = await generate('color=blue:s=64x64','-frames:v','1','-f','image2pipe','-vcodec','png');
  expect((await probeAsset(png,'image/png','PRO',png.length)).width).toBe(64);
  await expect(probeAsset(png.subarray(0,12),'image/png','PRO',png.length)).rejects.toThrow();
  const sound = await generate('sine=duration=1','-f','mp3');
  expect((await probeAsset(sound,'audio/mpeg','TRIAL',sound.length)).hasAudio).toBe(true);
  for (const seconds of [2,600]) {
    const movie = await generate('color=blue:s=64x64:r=1:d='+seconds,'-c:v','mpeg4',
      '-movflags','frag_keyframe+empty_moov','-f','mp4');
    const result = probeAsset(movie,'video/mp4','PRO',movie.length);
    if (seconds===600) await expect(result).rejects.toThrow('请求参数校验失败');
    else expect((await result).cover?.length).toBeGreaterThan(0);
  }
},150000);

it('有声视频生成十二张采样帧与单声道原始语音，音频不生成画面',async()=>{
  const {extractAssetInputs}=await import('./media-probe.js');
  const signal=AbortSignal.timeout(60000);
  const {stdout}=await promisify(execFile)('ffmpeg',['-v','error','-f','lavfi','-i','testsrc=s=96x64:r=5:d=14',
    '-f','lavfi','-i','sine=duration=14','-c:v','mpeg4','-c:a','aac','-movflags','frag_keyframe+empty_moov',
    '-f','mp4','pipe:1'],{encoding:'buffer',signal});
  const info={mediaType:'VIDEO' as const,hasAudio:true,durationMs:14000};
  const {images,speech}=await extractAssetInputs(stdout,info,signal);
  expect(images).toHaveLength(12);
  expect(images[0]!.equals(images[11]!)).toBe(false);
  expect(speech?.subarray(0,4).toString()).toBe('RIFF');
  expect(speech!.length).toBeGreaterThanOrEqual(14*32000);
  expect((await extractAssetInputs(speech!,{...info,mediaType:'AUDIO'},signal)).images).toHaveLength(0);
  expect((await extractAssetInputs(stdout,{...info,hasAudio:false},signal)).speech).toBeNull();
},90000);
