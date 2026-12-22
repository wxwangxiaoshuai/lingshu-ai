import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { AppError, type PlanCode } from '@lingshu/shared';
import {ASR_CHUNK_SECONDS,requiredSteps} from './domain/understanding.js';
import { checkAssetFile } from './domain/policy.js';

const PCM_BYTES_PER_SECOND=16000*2;

/** 将 16kHz 16-bit 单声道 WAV 按 60 秒分段并重建标准 44 字节 RIFF 头，避免超过同步 ASR 硬限。 */
export function sliceWavChunks(wav:Buffer,totalSeconds:number):Array<{wav:Buffer;seconds:number}> {
  const pcm=wav.subarray(44);
  const chunkCount=Math.max(1,Math.ceil(totalSeconds/ASR_CHUNK_SECONDS));
  const chunkBytes=ASR_CHUNK_SECONDS*PCM_BYTES_PER_SECOND;
  return Array.from({length:chunkCount},(_,i)=>{
    const start=i*chunkBytes;
    const slice=start<pcm.length?pcm.subarray(start,Math.min(pcm.length,start+chunkBytes)):pcm.subarray(Math.max(0,pcm.length-320));
    const header=Buffer.alloc(44);
    header.write('RIFF',0);
    header.writeUInt32LE(36+slice.length,4);
    header.write('WAVEfmt ',8);
    header.writeUInt32LE(16,16);
    header.writeUInt16LE(1,20);
    header.writeUInt16LE(1,22);
    header.writeUInt32LE(16000,24);
    header.writeUInt32LE(PCM_BYTES_PER_SECOND,28);
    header.writeUInt16LE(2,32);
    header.writeUInt16LE(16,34);
    header.write('data',36);
    header.writeUInt32LE(slice.length,40);
    const remaining=Math.max(1,totalSeconds-i*ASR_CHUNK_SECONDS);
    return {wav:Buffer.concat([header,slice]),seconds:Math.min(ASR_CHUNK_SECONDS,remaining)};
  });
}

const run = promisify(execFile);
const metadata = z.object({
  format:z.object({ format_name:z.string(), duration:z.coerce.number().optional() }),
  streams:z.array(z.object({codec_type:z.string(), codec_name:z.string().optional(),
    width:z.number().optional(), height:z.number().optional(), duration:z.coerce.number().optional(),
    disposition:z.object({attached_pic:z.number()}).optional()})),
});
const formats = 'mov,mp3,wav,jpeg_pipe,png_pipe,webp_pipe,heif';
const limits = {timeout:45000, maxBuffer:2*1024**2, killSignal:'SIGKILL' as const};
function invalid() {
  return AppError.of({code:'FILE_UPLOAD_VERIFY_FAILED',httpStatus:422,message:'文件损坏或与声明格式不符'});
}

function mimeMatches(mime:string, data:Buffer) {
  const head = data.toString('ascii',0,12);
  const brand = head.slice(8);
  if (mime==='image/jpeg') return data[0]===255 && data[1]===216 && data[2]===255;
  if (mime==='image/png') return data[0]===137 && head.slice(1,4)==='PNG';
  if (mime==='image/webp') return head.startsWith('RIFF') && brand==='WEBP';
  if (mime==='audio/mpeg') return head.startsWith('ID3') || (data[0]===255 && (data[1]! & 224)===224);
  if (mime.endsWith('wav')) return head.startsWith('RIFF') && brand==='WAVE';
  if (head.slice(4,8)!=='ftyp') return false;
  if (mime.startsWith('image/')) return ['heic','heix','hevc','hevx','mif1','msf1'].includes(brand);
  return mime==='video/quicktime' ? brand==='qt  ' : /^(isom|iso[2-9]|mp4[12]|avc1|M4[AV] |dash)$/.test(brand);
}

function dimensions(width:number,height:number) {
  if (!width || !height) return null;
  let a=width,b=height;
  while (b) [a,b]=[b,a%b];
  return width/a+':'+height/a;
}

/** 仅允许白名单容器和本地临时文件，禁用播放列表、网络协议与嵌套外链。 */
export async function probeAsset(data:Buffer,mime:string,plan:PlanCode,declaredBytes:number) {
  const type = checkAssetFile(plan,mime,data.length);
  if (data.length>declaredBytes || !mimeMatches(mime,data)) throw invalid();
  const dir = await mkdtemp(join(tmpdir(),'asset-probe-'));
  try {
    const path = join(dir,'media');
    await writeFile(path,data,{mode:0o600});
    const args = ['-v','error','-protocol_whitelist','file','-format_whitelist',formats,
      '-max_alloc','134217728','-threads','1'];
    const output = await run('ffprobe',[...args,'-show_streams','-show_format','-of','json',path],limits);
    const info = metadata.parse(JSON.parse(output.stdout));
    const video = info.streams.find(s=>s.codec_type==='video' && !s.disposition?.attached_pic);
    const audio = info.streams.some(s=>s.codec_type==='audio');
    if (type==='AUDIO' ? !audio || video : !video) throw invalid();
    const width = video?.width ?? 0, height = video?.height ?? 0;
    if (video && (!width || !height || width*height>64000000)) throw invalid();
    const durationMs = type==='IMAGE'? null : Math.ceil(1000*Math.max(info.format.duration ?? 0,
      ...info.streams.map(s=>s.duration ?? 0)));
    checkAssetFile(plan,mime,data.length,{declaredBytes,durationMs,decoded:true});
    const decode = ['-nostdin','-xerror',...args,'-i',path];
    await run('ffmpeg',[...decode,'-map','0:v:0?','-map','0:a:0?','-f','null','-'],limits);
    const cover = type==='VIDEO' ? (await run('ffmpeg',[...decode,'-frames:v','1','-vf','scale=720:-2',
      '-f','image2pipe','-vcodec','mjpeg','-'],{...limits,encoding:'buffer'})).stdout : null;
    if (cover && !cover.length) throw invalid();
    return { mediaType:type, durationMs, width:width||null, height:height||null, hasAudio:audio,
      fingerprint:createHash('sha256').update(data).digest('hex'), aspectRatio:dimensions(width,height), cover };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof Error && 'code' in error && error.code==='ENOENT') {
      throw AppError.of({code:'FILE_UPLOAD_VERIFY_FAILED',httpStatus:503,message:'媒体解码服务不可用'});
    }
    throw invalid();
  } finally {
    await rm(dir,{force:true,recursive:true});
  }
}

/** 仅处理已确认原件。一个解码进程完成等距采帧与音轨归一化，短片末帧补齐以匹配报价清单。 */
export async function extractAssetInputs(data:Buffer,media:Parameters<typeof requiredSteps>[0],signal:AbortSignal) {
  const {steps}=requiredSteps(media);
  const frames=steps.filter(step=>step==='VISION').length;
  const audio=steps.includes('ASR');
  const dir=await mkdtemp(join(tmpdir(),'asset-input-'));
  try {
    const input=join(dir,'original');
    await writeFile(input,data,{mode:0o600,signal});
    const args=['-nostdin','-v','error','-xerror','-protocol_whitelist','file','-format_whitelist',formats,
      '-max_alloc','134217728','-threads','1','-i',input];
    if(frames){
      const scale="scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease";
      const filter=media.mediaType==='IMAGE'?scale:
        'setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=2,fps='+frames*1000+'/'+media.durationMs+':round=up,'+scale;
      args.push('-map','0:V:0','-frames:v',String(frames),'-vf',filter,'-threads','1','-q:v','3',join(dir,'%d.jpg'));
    }
    if(audio)args.push('-map','0:a:0','-ac','1','-ar','16000','-c:a','pcm_s16le','-t','901',join(dir,'audio.wav'));
    await run('ffmpeg',args,{...limits,signal,timeout:90000});
    const images=await Promise.all(Array.from({length:frames},(_,i)=>readFile(join(dir,(i+1)+'.jpg'),{signal})));
    const speech=audio?await readFile(join(dir,'audio.wav'),{signal}):null;
    if(images.some(b=>!b.length)||speech&&speech.length<45)throw invalid();
    const totalSeconds=Math.ceil((media.durationMs??0)/1000);
    const speeches=speech?sliceWavChunks(speech,totalSeconds):[];
    return {images,speech,speeches};
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}
