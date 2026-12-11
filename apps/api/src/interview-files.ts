import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { interviewMaxChunks, interviewMaxSegments } from "../../../packages/core/interview";

export const interviewManifestSchema = z.array(z.number().int().positive().max(interviewMaxChunks))
  .min(1).max(interviewMaxSegments);

export const interviewPartsPath = (workspace: string) => join(workspace, "interview-parts");
const partName = (segment: number, index: number) => segment + "-" + index + ".bin";
const partPath = (workspace: string, segment: number, index: number) =>
  join(interviewPartsPath(workspace), partName(segment, index));

export async function readInterviewPart(workspace: string, segment: number, index: number) {
  return readFile(partPath(workspace, segment, index)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

export async function stageInterviewPart(workspace: string, segment: number, index: number, bytes: Buffer) {
  const directory = interviewPartsPath(workspace);
  async function ensureArchiveDirectory() {
    await mkdir(directory, { recursive: true, mode: 0o770 });
    // The API uploads over SFTP and the encoder runs with a different UID.
    // chmod is explicit so the uploader's umask cannot drop group write access.
    await chmod(workspace, 0o2770);
    await chmod(directory, 0o2770);
  }
  const temporary = join(directory, randomUUID() + ".tmp");
  let published = false;
  const writePart = () => writeFile(temporary, bytes, { flag: "wx", mode: 0o640 });
  const discard = async () => { if (!published) await rm(temporary, { force: true }); };
  try {
    if (segment === 0 && index === 0) await ensureArchiveDirectory();
    try {
      await writePart();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await ensureArchiveDirectory();
      await writePart();
    }
  } catch (error) {
    await discard().catch(() => {});
    throw error;
  }
  return {
    async publish() {
      await rename(temporary, partPath(workspace, segment, index));
      published = true;
    },
    discard,
  };
}

export async function hasInterviewParts(workspace: string, manifest: number[]) {
  const parts = new Set(await readdir(interviewPartsPath(workspace)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  }));
  return manifest.every((count, segment) => {
    for (let index = 0; index < count; index++)
      if (!parts.has(partName(segment, index))) return false;
    return true;
  });
}

const run = promisify(execFile);
const options = { windowsHide: true, maxBuffer: 256 * 1024 };
const ffmpeg = (args: string[]) => run(process.env.FFMPEG_PATH || "ffmpeg", [
  "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args,
], options);

export async function interviewMediaDuration(path: string) {
  const { stdout } = await run(process.env.FFPROBE_PATH || "ffprobe", [
    "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", path,
  ], options);
  const { streams } = JSON.parse(stdout) as { streams: { codec_type: string; duration?: string }[] };
  const duration = Math.min(
    Number(streams.find(stream => stream.codec_type === "video")?.duration),
    Number(streams.find(stream => stream.codec_type === "audio")?.duration),
  );
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error("Interview recording must have both audio and video");
  return Math.floor(duration * 1000);
}

export async function encodeBrowserInterview(workspace: string, manifest: number[], output: string) {
  const build = join(workspace, "encode-" + randomUUID());
  await mkdir(build, { recursive: true });
  try {
    const normalized: string[] = [];
    for (const [segment, count] of manifest.entries()) {
      const source = join(build, segment + ".media");
      for (let index = 0; index < count; index++)
        await appendFile(source, await readFile(partPath(workspace, segment, index)));
      const clip = join(build, segment + ".mp4");
      await ffmpeg([
        "-xerror", "-threads", "1", "-i", source, "-map", "0:v:0", "-map", "0:a:0",
        "-vf", "fps=15,scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,setsar=1",
        "-c:v", "libx264", "-threads", "1", "-preset", "veryfast", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-ar", "48000", "-ac", "1", "-b:a", "64k", "-shortest", clip,
      ]);
      normalized.push(segment + ".mp4");
      await rm(source, { force: true });
    }
    const list = join(build, "clips.txt");
    await writeFile(list, normalized.map(file => "file " + file + "\n").join(""));
    await ffmpeg(["-f", "concat", "-safe", "1", "-i", list, "-map", "0:v:0", "-map", "0:a:0",
      "-c", "copy", "-movflags", "+faststart", output]);
    return interviewMediaDuration(output);
  } finally {
    await rm(build, { force: true, recursive: true });
  }
}
