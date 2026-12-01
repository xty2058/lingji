// ffmpeg 封装：读取录像信息、抽音频、裁剪成竖版带字幕短片。
// 服务器上需要装 ffmpeg（带 libass）；路径用 FFMPEG_PATH 指定，默认从 PATH 里找。
import { spawn } from 'node:child_process';

export interface Media {
  probe(file: string): Promise<{ durationSec: number; width: number; height: number }>;
  /** 抽出一段音频，转成单声道 16k 的 mp3（体积小，适合上传给语音识别）。 */
  extractAudio(file: string, startSec: number, durationSec: number, out: string): Promise<void>;
  /** 裁出一段并转成 720x1280 竖版：完整画面居中，上下用模糊的画面填充，烧录字幕。assFile 是 cwd 下的文件名。 */
  renderClip(req: { cwd: string; source: string; startSec: number; durationSec: number; assFile: string; out: string }): Promise<void>;
}

function run(bin: string, args: string[], cwd: string | undefined, timeoutMs: number, okCodes = [0]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-6000); });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('ffmpeg 处理超时')); }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(new Error((err as NodeJS.ErrnoException).code === 'ENOENT' ? '服务器没有安装 ffmpeg' : 'ffmpeg 启动失败')); });
    child.on('close', (code) => { clearTimeout(timer); okCodes.includes(code ?? -1) ? resolve(stderr) : reject(new Error(`ffmpeg 处理失败：${stderr.trim().split('\n').at(-1)?.slice(0, 160) ?? ''}`)); });
  });
}

export function createMedia(bin = process.env.FFMPEG_PATH || 'ffmpeg', requireAudio = true): Media {
  return {
    async probe(file) {
      // 不带输出参数时 ffmpeg 会打印文件信息然后以 1 退出
      const info = await run(bin, ['-hide_banner', '-i', file], undefined, 60_000, [0, 1]);
      const d = /Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(info);
      const v = /Stream #.*Video:.*?[ ,](\d{2,5})x(\d{2,5})/.exec(info);
      if (!d || !v) throw new Error('这个文件不是可识别的视频');
      if (requireAudio && !/Stream #.*Audio:/.test(info)) throw new Error('这个视频没有声音，无法识别讲解内容');
      return { durationSec: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]), width: Number(v[1]), height: Number(v[2]) };
    },
    async extractAudio(file, startSec, durationSec, out) {
      await run(bin, ['-hide_banner', '-y', '-ss', String(startSec), '-i', file, '-t', String(durationSec), '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', out], undefined, 5 * 60_000);
    },
    async renderClip(req) {
      const filter = [
        '[0:v]split=2[a][b]',
        '[a]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=20:5[bg]',
        '[b]scale=720:1280:force_original_aspect_ratio=decrease[fg]',
        `[bg][fg]overlay=(W-w)/2:(H-h)/2,ass=${req.assFile}[v]`,
      ].join(';');
      // -ss 放在输入前并重新编码：流拷贝只能从关键帧开始，起点会偏，还可能黑屏
      await run(bin, ['-hide_banner', '-y', '-ss', String(req.startSec), '-i', req.source, '-t', String(req.durationSec), '-filter_complex', filter, '-map', '[v]', '-map', '0:a:0',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', req.out], req.cwd, 15 * 60_000);
    },
  };
}
